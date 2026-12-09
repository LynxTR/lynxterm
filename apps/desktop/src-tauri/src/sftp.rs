use std::path::{Path, PathBuf};

use russh_sftp::client::SftpSession;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::time::{Duration, Instant};

use crate::err;
use crate::ssh::{Sessions, describe};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    name: String,
    is_dir: bool,
    size: u64,
}

#[derive(Serialize)]
pub struct Listing {
    path: String,
    entries: Vec<Entry>,
}

// fresh SFTP channel per call; cache one per session if browsing feels slow.
async fn open(sessions: &Sessions, id: u32) -> Result<SftpSession, String> {
    let channel = sessions
        .handle(id)?
        .channel_open_session()
        .await
        .map_err(describe)?;
    channel
        .request_subsystem(true, "sftp")
        .await
        .map_err(describe)?;
    SftpSession::new(channel.into_stream()).await.map_err(err)
}

fn join(dir: &str, name: &str) -> String {
    format!("{}/{name}", dir.trim_end_matches('/'))
}

/// Copies, reporting bytes done to webview about 10 times a second.
async fn pump(
    mut from: impl AsyncRead + Unpin,
    mut to: impl AsyncWrite + Unpin,
    progress: &Channel<u64>,
) -> Result<(), String> {
    let mut buf = vec![0u8; 64 * 1024];
    let (mut done, mut sent) = (0u64, Instant::now());
    loop {
        let n = from.read(&mut buf).await.map_err(err)?;
        if n == 0 {
            break;
        }
        to.write_all(&buf[..n]).await.map_err(err)?;
        done += n as u64;
        if sent.elapsed() > Duration::from_millis(100) {
            let _ = progress.send(done);
            sent = Instant::now();
        }
    }
    let _ = progress.send(done);
    to.shutdown().await.map_err(err)
}

/// Never overwrite: user drops into wrong folder, nothing lost.
async fn create_fresh(
    sftp: &SftpSession,
    dir: &str,
    name: &str,
) -> Result<russh_sftp::client::fs::File, String> {
    let path = join(dir, name);
    if sftp.try_exists(path.clone()).await.map_err(err)? {
        return Err(format!("{name} already exists in {dir}"));
    }
    sftp.create(path).await.map_err(err)
}

fn free_path(dir: &Path, name: &str) -> PathBuf {
    (0..)
        .map(|n| {
            dir.join(if n == 0 {
                name.to_string()
            } else {
                format!("{name}-{n}")
            })
        })
        .find(|p| !p.exists())
        .unwrap()
}

#[tauri::command]
pub async fn sftp_list(
    sessions: State<'_, Sessions>,
    id: u32,
    path: String,
) -> Result<Listing, String> {
    let sftp = open(&sessions, id).await?;
    let path = sftp
        .canonicalize(if path.is_empty() { "." } else { &path })
        .await
        .map_err(err)?;
    let mut entries = Vec::new();
    for e in sftp.read_dir(path.clone()).await.map_err(err)? {
        let name = e.file_name();
        if name == "." || name == ".." {
            continue;
        }
        let mut is_dir = e.file_type().is_dir();
        // Symlink to folder (like /bin) opens as folder; STAT follows links.
        if e.file_type().is_symlink() {
            is_dir = sftp
                .metadata(join(&path, &name))
                .await
                .is_ok_and(|m| m.file_type().is_dir());
        }
        entries.push(Entry {
            name,
            is_dir,
            size: e.metadata().size.unwrap_or(0),
        });
    }
    entries.sort_by_key(|e| (!e.is_dir, e.name.to_lowercase()));
    Ok(Listing { path, entries })
}

#[tauri::command]
pub async fn sftp_download(
    app: AppHandle,
    sessions: State<'_, Sessions>,
    id: u32,
    path: String,
    progress: Channel<u64>,
) -> Result<String, String> {
    // Name comes from server: plain file name only, no path tricks.
    let name: String = path
        .rsplit('/')
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control() && !"/\\:".contains(*c))
        .collect();
    let name = if name.is_empty() || name == "." || name == ".." {
        "download".into()
    } else {
        name
    };

    let sftp = open(&sessions, id).await?;
    let mut remote = sftp.open(path).await.map_err(err)?;
    let dir = app.path().download_dir().map_err(err)?;
    let target = free_path(&dir, &name);
    let local = tokio::fs::File::create_new(&target).await.map_err(err)?;
    if let Err(e) = pump(&mut remote, local, &progress).await {
        let _ = tokio::fs::remove_file(&target).await;
        return Err(e);
    }
    Ok(target.display().to_string())
}

#[tauri::command]
pub async fn sftp_upload(
    sessions: State<'_, Sessions>,
    id: u32,
    local: String,
    dir: String,
    progress: Channel<u64>,
) -> Result<(), String> {
    let local = PathBuf::from(local);
    if local.is_dir() {
        return Err("Folders can't be uploaded yet, only files".into());
    }
    let name = local
        .file_name()
        .ok_or("Not a file")?
        .to_string_lossy()
        .into_owned();
    let file = tokio::fs::File::open(&local).await.map_err(err)?;
    let sftp = open(&sessions, id).await?;
    let remote = create_fresh(&sftp, &dir, &name).await?;
    pump(file, remote, &progress).await
}

/// Server to server through this machine: hosts need not reach each other.
#[tauri::command]
pub async fn sftp_copy(
    sessions: State<'_, Sessions>,
    from: u32,
    path: String,
    to: u32,
    dir: String,
    progress: Channel<u64>,
) -> Result<(), String> {
    let name = path.rsplit('/').next().unwrap_or_default().to_string();
    let src = open(&sessions, from).await?;
    if src.metadata(path.clone()).await.map_err(err)?.is_dir() {
        return Err("Folders can't be copied yet, only files".into());
    }
    let dst = open(&sessions, to).await?;
    let file = src.open(path).await.map_err(err)?;
    let remote = create_fresh(&dst, &dir, &name).await?;
    pump(file, remote, &progress).await
}
