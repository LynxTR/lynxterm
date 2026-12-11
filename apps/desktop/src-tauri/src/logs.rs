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
    /// File path; docker: container, or services when project set (none: all); journal: unit;
    /// swarm: services, short names when project (stack) set (none: all).
    path: String,
    /// "" file, "docker", "journal", "swarm".
    #[serde(default, skip_serializing_if = "String::is_empty")]
    kind: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    project: String,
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

/// Container, service, project, unit: no leading dash, never read as an option.
fn name(s: &str) -> Result<String, String> {
    let ok = s.starts_with(|c: char| c.is_ascii_alphanumeric())
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "_.@:-".contains(c));
    ok.then(|| quote(s))
        .ok_or_else(|| format!("Not a container, service or unit name: {s}"))
}

/// On a host that isn't a Swarm manager: one clear line, exit 1, loop retries with backoff.
const NOT_MANAGER: &str = "ERROR lynxterm: this host is not a Docker Swarm manager. docker service \
    logs works only on a manager node: open this log on one (docker node ls there lists them).";

/// `docker service logs`, manager only. Services short (`api`) or full (`shop_api`) with a
/// stack. Stack without services: listed each run, new services join. Several: one per
/// service, `wait` (exit code 0).
fn swarm(path: &str, stack: &str) -> Result<String, String> {
    const RUN: &str = "docker service logs -f --timestamps --no-task-ids $S";
    let full = |s: &str| match stack {
        "" => s.to_string(),
        _ if s.starts_with(&format!("{stack}_")) => s.to_string(),
        _ => format!("{stack}_{s}"),
    };
    let services: Vec<_> = path
        .split_whitespace()
        .map(|s| name(&full(s)))
        .collect::<Result<_, _>>()?;
    let run = match (stack, services.as_slice()) {
        ("", []) => return Err("Pick a stack or a service".into()),
        (_, [one]) => format!("{RUN} {one}"),
        (_, []) => format!(
            "for s in $(docker stack services --format '{{{{.Name}}}}' {}); do {RUN} \"$s\" & done; wait",
            name(stack)?
        ),
        _ => format!(
            "for s in {}; do {RUN} \"$s\" & done; wait",
            services.join(" ")
        ),
    };
    Ok(format!(
        "if [ \"$(docker info --format '{{{{.Swarm.ControlAvailable}}}}' 2>/dev/null)\" = false ]; \
         then echo '{NOT_MANAGER}'; false; else {run}; fi"
    ))
}

/// First line: server's UTC offset (`+0100`), so zone-less stamps place right. No pty: `read`
/// waits on stdin, EOF from stop or dropped link ends it, quiet source or not. `read` and kill
/// share last line: bash reads its script byte by byte, so a separate `read` would swallow it.
/// Docker, journal: rerun when it exits (container recreated), backoff to 60 s, `--since` a second
/// before exit: whole-second stamps, a few lines twice beats lines lost. `\x1e<mark>` lines: run and exit code, mark unguessable to the
/// source. `kill 0`: sshd gave the session its own process group, loop and children go too.
fn script(kind: &str, path: &str, project: &str, mark: &str) -> Result<String, String> {
    let (run, first, since) = match kind {
        "" | "file" => {
            return Ok(format!(
                "date +%z\ntail -n 1000 -F -- {} 2>&1 & read -r _; kill $! 2>/dev/null\n",
                quote(path)
            ));
        }
        "docker" if !project.is_empty() => {
            let services: Result<Vec<_>, _> = path.split_whitespace().map(name).collect();
            let run = format!(
                "docker compose -p {} logs -f --no-color --timestamps $S {}",
                name(project)?,
                services?.join(" ")
            );
            (run, "--tail 1000", "--since ")
        }
        "docker" => {
            let run = format!("docker logs -f --timestamps $S {}", name(path.trim())?);
            (run, "--tail 1000", "--since ")
        }
        "swarm" => (swarm(path, project)?, "--tail 1000", "--since "),
        "journal" => {
            let run = format!("journalctl -f -o short-iso $S -u {}", name(path.trim())?);
            (run, "-n 1000", "--since @")
        }
        _ => return Err(format!("Unknown log source: {kind}")),
    };
    if mark.len() < 16 || !mark.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err("Bad source mark".into());
    }
    Ok(format!(
        r#"date +%z
(S='{first}'; d=1
while :; do
printf '\036{mark} run\n'
s=$(date +%s)
{run} 2>&1
c=$?
e=$(date +%s)
printf '\n\036{mark} exit %s\n' "$c"
[ $((e - s)) -gt 60 ] && d=1
sleep $d
[ $d -lt 60 ] && d=$((d * 2))
S="{since}$((e - 1))"
done) & read -r _; kill 0
"#
    ))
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
    kind: String,
    project: String,
    mark: String,
    on_data: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    let script = script(&kind, &path, &project, &mark)?;
    let vault_id = vault.id()?;
    let start = async {
        let handle = watched.pick(&sessions, &vault, None, &host_id).await?;
        let opened = async {
            let channel = handle.channel_open_session().await?;
            channel.exec(true, "sh -s").await?;
            channel.data(script.as_bytes()).await?;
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

    const MARK: &str = "0123456789abcdef";
    fn file(path: &str) -> String {
        script("", path, "", "").unwrap()
    }

    #[test]
    fn path_stays_one_argument() {
        let s = file("/var/log/it's; rm -rf ~");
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
                .write_all(file(log.to_str().unwrap()).as_bytes())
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

    #[test]
    fn names_never_become_options_or_code() {
        let compose = script("docker", "api web", "shop", MARK).unwrap();
        assert!(
            compose.contains(
                "docker compose -p 'shop' logs -f --no-color --timestamps $S 'api' 'web' 2>&1"
            ),
            "{compose}"
        );
        assert!(
            script("docker", "web", "", MARK)
                .unwrap()
                .contains("docker logs -f --timestamps $S 'web' 2>&1")
        );
        assert!(
            script("journal", "nginx.service", "", MARK)
                .unwrap()
                .contains("-u 'nginx.service'")
        );
        for bad in ["-f", "a;b", "$(id)", "a'b", "", "a b"] {
            assert!(script("docker", bad, "", MARK).is_err(), "{bad}");
            assert!(script("journal", bad, "", MARK).is_err(), "{bad}");
        }
        assert!(script("docker", "web", "--all", MARK).is_err());
        let swarm = "docker service logs -f --timestamps --no-task-ids $S";
        let one = format!("{swarm} 'shop_web'; fi 2>&1");
        for (path, stack) in [("web", "shop"), ("shop_web", "shop"), ("shop_web", "")] {
            let s = script("swarm", path, stack, MARK).unwrap();
            assert!(s.contains(&one), "{path} {stack}: {s}");
            assert!(s.contains("if [ \"$(docker info --format '{{.Swarm.ControlAvailable}}' 2>/dev/null)\" = false ]; then echo 'ERROR lynxterm: this host is not a Docker Swarm manager."), "{s}");
        }
        assert!(
            script("swarm", "api shop_web", "shop", MARK)
                .unwrap()
                .contains(&format!(
                    "else for s in 'shop_api' 'shop_web'; do {swarm} \"$s\" & done; wait; fi 2>&1"
                ))
        );
        assert!(
            script("swarm", "", "shop", MARK)
                .unwrap()
                .contains("for s in $(docker stack services --format '{{.Name}}' 'shop'); do")
        );
        assert!(script("swarm", "", "", MARK).is_err());
        for bad in ["-f", "a;b", "$(id)", "a'b"] {
            assert!(script("swarm", bad, "", MARK).is_err(), "{bad}");
            assert!(script("swarm", "", bad, MARK).is_err(), "{bad}");
        }
        assert!(script("docker", "web", "", "short").is_err());
        assert!(script("docker", "web", "", "0123456789abcdeg").is_err());
        assert!(script("exec", "web", "", MARK).is_err());
    }

    /// Fake docker: exits 3 first, then hangs. Loop reruns with --since; stop ends loop and
    /// the hanging child (output would never close otherwise).
    #[test]
    #[cfg(unix)]
    fn reruns_with_since_and_stop_ends_everything() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        use std::os::unix::process::CommandExt;
        use std::process::{Command, Stdio};
        use std::time::Duration;
        let dir = std::env::temp_dir().join(format!("lynxterm-loop-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("docker");
        std::fs::write(
            &fake,
            format!(
                "#!/bin/sh\necho \"args: $*\"\n[ -e {0}/ran ] && exec sleep 30\n: > {0}/ran\nexit 3\n",
                dir.display()
            ),
        )
        .unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        for sh in ["sh", "bash"] {
            let _ = std::fs::remove_file(dir.join("ran"));
            let Ok(mut child) = Command::new(sh)
                .arg("-s")
                .env(
                    "PATH",
                    format!("{}:{}", dir.display(), std::env::var("PATH").unwrap()),
                )
                // Own group: `kill 0` must not hit the test runner.
                .process_group(0)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
            else {
                continue;
            };
            let mut stdin = child.stdin.take().unwrap();
            let s = script("docker", "web", "", MARK).unwrap();
            stdin.write_all(s.as_bytes()).unwrap();
            std::thread::sleep(Duration::from_millis(1800));
            drop(stdin);
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || tx.send(child.wait_with_output()));
            let out = rx
                .recv_timeout(Duration::from_secs(5))
                .unwrap_or_else(|_| panic!("{sh}: loop outlived stop"))
                .unwrap();
            let text = String::from_utf8_lossy(&out.stdout);
            // Blank line before each exit: a last line with no newline can't swallow it.
            let lines: Vec<_> = text.lines().skip(1).filter(|l| !l.is_empty()).collect();
            let run = format!("\x1e{MARK} run");
            assert_eq!(lines[0], run, "{sh}: {text}");
            assert_eq!(
                lines[1], "args: logs -f --timestamps --tail 1000 web",
                "{sh}"
            );
            assert_eq!(lines[2], format!("\x1e{MARK} exit 3"), "{sh}");
            assert_eq!(lines[3], run, "{sh}");
            assert!(
                lines[4].starts_with("args: logs -f --timestamps --since 1"),
                "{sh}: {text}"
            );
        }
        std::fs::remove_dir_all(dir).unwrap();
    }
}
