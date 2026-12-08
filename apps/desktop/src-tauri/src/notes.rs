use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::State;
use tauri::ipc::{InvokeBody, Request, Response};

use crate::err;
use crate::sync::HTTP;
use crate::vault::{Open, Vault, new_id};

const KIND: &str = "note";
const MAX_IMAGE: usize = 50 * 1024 * 1024;
// Up to 50 MB each way: far past HTTP client's 60 s default.
const TRANSFER: Duration = Duration::from_secs(600);

#[derive(Serialize, Deserialize)]
pub struct Note {
    #[serde(default)]
    id: String,
    name: String,
    body: String,
    /// Refs only. Bytes sealed in `<vault id>.blobs/` and on Worker's R2.
    #[serde(default)]
    images: Vec<NoteImage>,
    /// Fields from newer app versions. Kept: older app's save can't drop them.
    #[serde(flatten)]
    extra: serde_json::Map<String, serde_json::Value>,
}

/// Name, type, size: webview's. Rust needs only id.
#[derive(Serialize, Deserialize)]
struct NoteImage {
    id: String,
    #[serde(flatten)]
    extra: serde_json::Map<String, serde_json::Value>,
}

/// Ids from webview name files: hex only.
fn is_blob_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Images gone from a note and in no other note on this device. Older apps keep refs they
/// don't know, so nothing still in use goes.
fn unused(v: &Open, images: Vec<NoteImage>) -> Vec<String> {
    let used: BTreeSet<String> = (v.list::<Note>(KIND).unwrap_or_default().into_iter())
        .flat_map(|(_, n)| n.images)
        .map(|i| i.id)
        .collect();
    images
        .into_iter()
        .map(|i| i.id)
        .filter(|id| is_blob_id(id) && !used.contains(id))
        .collect()
}

/// Worker to send images to: none for local vault, or notes kept off sync.
fn upload_target(v: &Open) -> Result<Option<(String, String)>, String> {
    let skip = v.skipped().iter().any(|k| k == KIND);
    Ok(v.sync_target()?
        .filter(|_| !skip)
        .map(|(url, token, _)| (url, token)))
}

type Gone = (Vec<String>, PathBuf, Option<(String, String, u64)>);

/// Best effort: offline, or a Worker without R2, keeps its sealed copy.
async fn forget((ids, dir, target): Gone) {
    for id in ids {
        let _ = fs::remove_file(dir.join(&id));
        let _ = fs::remove_file(dir.join(format!("{id}.new")));
        if let Some((url, token, _)) = &target {
            let _ = send(
                HTTP.delete(format!("{url}/v1/blob/{id}"))
                    .bearer_auth(token),
            )
            .await;
        }
    }
}

async fn send(req: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
    let res = req
        .timeout(TRANSFER)
        .send()
        .await
        .map_err(|e| format!("Can't reach your Worker: {e}"))?;
    if res.status().is_success() {
        return Ok(res);
    }
    #[derive(Deserialize)]
    struct Fail {
        error: String,
    }
    let status = res.status();
    Err(res
        .json::<Fail>()
        .await
        .map_or_else(|_| status.to_string(), |f| f.error))
}

async fn upload(url: &str, token: &str, id: &str, data: Vec<u8>) -> Result<(), String> {
    send(
        HTTP.put(format!("{url}/v1/blob/{id}"))
            .bearer_auth(token)
            .body(data),
    )
    .await
    .map(drop)
}

/// Images added offline, on a local vault later synced, or before Worker had R2. Stops at
/// first failure: offline or no bucket, next sync tries again.
pub async fn upload_pending(vault: &Vault, vault_id: &str) {
    let Ok((dir, Some((url, token)))) =
        vault.with_same(vault_id, |v| Ok((v.blob_dir(), upload_target(v)?)))
    else {
        return;
    };
    let names = fs::read_dir(&dir).into_iter().flatten().flatten();
    for name in names.filter_map(|e| e.file_name().into_string().ok()) {
        let Some(id) = name.strip_suffix(".new") else {
            continue;
        };
        let Ok(data) = fs::read(dir.join(&name)) else {
            continue;
        };
        if upload(&url, &token, id, data).await.is_err() {
            return;
        }
        let _ = fs::rename(dir.join(&name), dir.join(id));
    }
}

#[tauri::command]
pub fn notes_list(vault: State<'_, Vault>) -> Result<Vec<Note>, String> {
    let items = vault.with(|v| v.list::<Note>(KIND))?;
    Ok(items.into_iter().map(|(id, n)| Note { id, ..n }).collect())
}

#[tauri::command]
pub async fn note_save(vault: State<'_, Vault>, mut note: Note) -> Result<String, String> {
    if note.id.is_empty() {
        note.id = new_id();
    } else if !note.id.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err("Not a saved item".into());
    }
    let gone = vault.with(|v| {
        let old = v
            .get_kind::<Note>(&note.id, KIND)
            .map_or(Vec::new(), |n| n.images);
        v.put(&note.id, KIND, &note)?;
        Ok((unused(v, old), v.blob_dir(), v.sync_target()?))
    })?;
    forget(gone).await;
    Ok(note.id)
}

#[tauri::command]
pub async fn note_delete(vault: State<'_, Vault>, id: String) -> Result<(), String> {
    let gone = vault.with(|v| {
        let old: Note = v.get_kind(&id, KIND)?;
        v.delete(&id)?;
        Ok((unused(v, old.images), v.blob_dir(), v.sync_target()?))
    })?;
    forget(gone).await;
    Ok(())
}

/// Raw body: image bytes. Returns its id; name and type go in the note.
#[tauri::command]
pub async fn note_image_add(
    vault: State<'_, Vault>,
    request: Request<'_>,
) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Send the image bytes".into());
    };
    if bytes.len() > MAX_IMAGE {
        return Err("Images can be up to 50 MB".into());
    }
    let id = new_id();
    let (dir, data, target) =
        vault.with(|v| Ok((v.blob_dir(), v.seal_blob(&id, bytes), upload_target(v)?)))?;
    fs::create_dir_all(&dir).map_err(err)?;
    let pending = dir.join(format!("{id}.new"));
    fs::write(&pending, &data).map_err(err)?;
    // Failed: stays pending, next sync sends it.
    if let Some((url, token)) = target
        && upload(&url, &token, &id, data).await.is_ok()
    {
        let _ = fs::rename(&pending, dir.join(&id));
    }
    Ok(id)
}

/// Decrypted image bytes. Fetched from Worker the first time, then kept sealed here.
#[tauri::command]
pub async fn note_image(vault: State<'_, Vault>, id: String) -> Result<Response, String> {
    if !is_blob_id(&id) {
        return Err("No such image".into());
    }
    let (vault_id, dir, target) = vault.with(|v| Ok((v.id(), v.blob_dir(), v.sync_target()?)))?;
    let local = fs::read(dir.join(&id)).or_else(|_| fs::read(dir.join(format!("{id}.new"))));
    let fetched = local.is_err();
    let data = match local {
        Ok(data) => data,
        Err(_) => {
            let (url, token, _) = target.ok_or("This image isn't on this device")?;
            let res = send(HTTP.get(format!("{url}/v1/blob/{id}")).bearer_auth(&token)).await?;
            res.bytes().await.map_err(err)?.to_vec()
        }
    };
    let mut plain = vault.with_same(&vault_id, |v| v.open_blob(&id, &data))?;
    // Kept only once it decrypts; temp file and rename, so a crash leaves no half file.
    if fetched {
        let part = dir.join(format!("{id}.part"));
        let _ = fs::create_dir_all(&dir)
            .and_then(|()| fs::write(&part, &data))
            .and_then(|()| fs::rename(&part, dir.join(&id)));
    }
    Ok(Response::new(std::mem::take(&mut *plain)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vault;

    #[test]
    fn unknown_fields_survive_a_save() {
        let json = r#"{"name":"a","body":"b","images":[{"id":"x","name":"y.png"}],"pin":true}"#;
        let note: Note = serde_json::from_str(json).unwrap();
        let back = serde_json::to_value(&note).unwrap();
        assert_eq!(back["images"][0]["name"], "y.png");
        assert_eq!(back["pin"], true);
    }

    #[test]
    fn only_images_no_note_uses_go() {
        let path = std::env::temp_dir().join(format!("lynxterm-notes-{}.json", std::process::id()));
        let (mut open, _) =
            vault::create(path.clone(), "correct horse battery", vault::FAST).unwrap();
        let (shared, own) = (new_id(), new_id());
        let note = |id: &str, images: &[&str]| -> Note {
            serde_json::from_value(serde_json::json!({
                "id": id, "name": id, "body": "",
                "images": images.iter().map(|i| serde_json::json!({ "id": i })).collect::<Vec<_>>(),
            }))
            .unwrap()
        };
        open.put("a", KIND, &note("a", &[&shared, &own])).unwrap();
        open.put("b", KIND, &note("b", &[&shared])).unwrap();
        open.put("a", KIND, &note("a", &[])).unwrap();
        let dropped = note("a", &[&shared, &own, "../vault"]).images;
        assert_eq!(unused(&open, dropped), [own]);

        let sealed = open.seal_blob(&shared, b"png");
        assert_eq!(&*open.open_blob(&shared, &sealed).unwrap(), b"png");
        assert!(
            open.open_blob(&new_id(), &sealed).is_err(),
            "bound to its id"
        );
        let _ = std::fs::remove_file(path);
    }
}
