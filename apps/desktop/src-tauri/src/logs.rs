use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use russh::ChannelMsg;
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};
use tokio::sync::oneshot;

use crate::metrics::Watched;
use crate::ssh::{self, Sessions};
use crate::vault::Vault;

const KIND: &str = "log";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogSource {
    #[serde(default)]
    id: String,
    host_id: String,
    path: String,
}

crate::kind_commands!(logs_list, log_save(log): LogSource, KIND);

/// Dropped sender ends that tail.
#[derive(Default)]
pub struct Tails {
    next: AtomicU32,
    open: Mutex<HashMap<u32, oneshot::Sender<()>>>,
}

impl Tails {
    pub fn clear(&self) {
        self.open.lock().unwrap().clear();
    }
}

/// POSIX single quotes; `~/` kept as `"$HOME"/`.
pub(crate) fn quote(s: &str) -> String {
    match s.strip_prefix("~/") {
        Some(rest) => format!("\"$HOME\"/{}", quote(rest)),
        None => format!("'{}'", s.replace('\'', r"'\''")),
    }
}

/// First line: server's UTC offset (`+0100`), so zone-less stamps place right. No pty: `read`
/// waits on stdin, EOF from stop or dropped link kills tail, quiet file or not. One line: bash
/// reads its script byte by byte, so a separate `read` would swallow the `kill` line.
fn script(path: &str) -> String {
    format!(
        "date +%z\ntail -n 1000 -F -- {} 2>&1 & read -r _; kill $! 2>/dev/null\n",
        quote(path)
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn logs_tail(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    vault: State<'_, Vault>,
    watched: State<'_, Watched>,
    tails: State<'_, Tails>,
    host_id: String,
    path: String,
    on_data: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    let vault_id = vault.id()?;
    let start = async {
        let handle = watched.pick(&sessions, &vault, None, &host_id).await?;
        let opened = async {
            let channel = handle.channel_open_session().await?;
            channel.exec(true, "sh -s").await?;
            channel.data(script(&path).as_bytes()).await?;
            Ok::<_, russh::Error>(channel)
        };
        // Dead pooled link: next try reconnects.
        let channel = opened.await.map_err(|e| {
            watched.forget(&host_id);
            ssh::describe(e)
        })?;
        Ok::<_, String>((handle, channel))
    };
    let (handle, mut channel) = tokio::time::timeout(Duration::from_secs(20), start)
        .await
        .map_err(|_| {
            watched.forget(&host_id);
            "The host took over 20 seconds to answer".to_string()
        })??;

    let id = tails.next.fetch_add(1, Ordering::Relaxed);
    let (tx, mut stop) = oneshot::channel();
    // Inside vault lock: Lock clears it, or it was locked meanwhile and dropping ends it.
    vault.with_same(&vault_id, |_| {
        tails.open.lock().unwrap().insert(id, tx);
        Ok(())
    })?;
    tauri::async_runtime::spawn(async move {
        // Held while tailing: `metrics_unwatch` won't disconnect a link still in use.
        let _handle = handle;
        loop {
            tokio::select! {
              msg = channel.wait() => match msg {
                Some(ChannelMsg::Data { data }) | Some(ChannelMsg::ExtendedData { data, .. }) => {
                  if on_data.send(InvokeResponseBody::Raw(data.to_vec())).is_err() { break }
                }
                Some(ChannelMsg::Close) | None => break,
                _ => {}
              },
              _ = &mut stop => break,
            }
        }
        let _ = channel.eof().await;
        // Empty frame: tail ended.
        let _ = on_data.send(InvokeResponseBody::Raw(Vec::new()));
        app.state::<Tails>().open.lock().unwrap().remove(&id);
    });
    Ok(id)
}

#[tauri::command]
pub fn logs_stop(tails: State<'_, Tails>, id: u32) {
    tails.open.lock().unwrap().remove(&id);
}

#[cfg(test)]
mod tests {
    use super::{quote, script};

    #[test]
    fn path_stays_one_argument() {
        let s = script("/var/log/it's; rm -rf ~");
        assert!(
            s.contains(r"-- '/var/log/it'\''s; rm -rf ~' 2>&1 & read"),
            "{s}"
        );
        assert_eq!(quote("~/app/it's.log"), r#""$HOME"/'app/it'\''s.log'"#);
        assert_eq!(quote("/a/~/b"), "'/a/~/b'");
    }

    /// bash reads scripts byte by byte: `kill` must share the `read` line or tail outlives stop.
    #[test]
    #[cfg(unix)]
    fn stop_kills_tail_in_dash_and_bash() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        use std::time::Duration;
        let dir = std::env::temp_dir().join(format!("lynxterm-logs-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let log = dir.join("a.log");
        std::fs::write(&log, "one\n").unwrap();
        for sh in ["sh", "bash"] {
            let Ok(mut child) = Command::new(sh)
                .arg("-s")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
            else {
                continue;
            };
            let mut stdin = child.stdin.take().unwrap();
            stdin
                .write_all(script(log.to_str().unwrap()).as_bytes())
                .unwrap();
            std::thread::sleep(Duration::from_millis(300));
            drop(stdin);
            // Live tail keeps stdout open: output never ends.
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || tx.send(child.wait_with_output()));
            let out = rx
                .recv_timeout(Duration::from_secs(5))
                .unwrap_or_else(|_| panic!("{sh}: tail outlived stop"))
                .unwrap();
            let text = String::from_utf8_lossy(&out.stdout);
            assert!(text.lines().nth(1) == Some("one"), "{sh}: {text}");
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
