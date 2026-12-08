# Vaults on the lock screen, passwords, notes

Built and released as 2.0, with the defaults listed under To confirm. Images in notes ship with paste and the Add image tile; drag and drop waits (Tauri takes file drops before the webview). Upgrade steps for users: [upgrade-2.0.md](../upgrade-2.0.md).

1. A device holds several vaults and the lock screen picks one. A local vault lives on this device only; a remote vault syncs through its Worker.
2. Passwords become a vault item kind.
3. Notes become a vault item kind.

The Worker doesn't change for these. Kinds are opaque strings to it, and it keeps holding one vault. Images in notes come later, as phase 2, and add an R2 bucket to the default deploy.

## 1. Vaults

### Files and ids, no migration

- The app data dir holds `vault.json` (today's file) plus `vault-<32 hex>.json` for each vault added later. The first vault on a fresh install is still `vault.json`, so single-vault installs look exactly like today and survive a downgrade.
- The file stem is the vault id: `vault`, `vault-3f9c...`.
- The remembered key lives in the OS keyring under account `<id>-key`. Today's account is `vault-key`, which is that rule for id `vault`, so existing installs quick-unlock as before.
- Ids coming from the webview must start with `vault` and hold only letters, digits and `-`. Anything else is refused before a path is built.

### Vault file

```rust
#[derive(Serialize, Deserialize)]
struct VaultFile {
    /// Lock screen label. Plain text, this device only, never synced.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    name: String,
    #[serde(flatten)]
    header: Header,
    items: BTreeMap<String, Item>,
    /// Some = remote vault. `url` is already plain text here.
    sync: Option<SyncConfig>,
}
```

Display name: `name`, else the Worker host, else "Local vault". Local or remote comes from `sync`, so connecting a local vault to a Worker in Settings -> Sync turns it remote with no extra state.

### Commands

| Command                                                        | Change                                                                                   |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `vaults_list() -> [{ id, name, url, open }]`                   | New. Reads only `name` and `sync.url` from each file; no keys touched                    |
| `vault_status(id?)`                                            | `"none"` when there are no vault files; otherwise quick-unlocks `id` if it is remembered |
| `vault_create(name, password, rememberDevice) -> { id, code }` | Writes a new file each call                                                              |
| `vault_join(name, url, password, rememberDevice) -> id`        | Refuses a Worker this device already has a vault for                                     |
| `vault_unlock(id, password, rememberDevice)`                   | Takes `id`                                                                               |
| `vault_recover(id, code, newPassword)`                         | Takes `id`                                                                               |
| `vault_lock()`                                                 | Also stops tunnels, terminal sessions and monitor connections                            |
| `vault_erase(password)`                                        | Removes the open vault only                                                              |

### Lock is a clean slate

- `vault_lock` drops the open vault and its keyring key (as today), then aborts running tunnels (`forwards::Running`), closes terminal sessions (`ssh::Sessions`) and drops monitor connections (`metrics::Watched`). Each needs a small `stop_all` / `clear` next to its map.
- The webview reloads right after. Nothing decrypted from the old vault stays in JS memory, and no store needs its own reset on a switch.
- Behavior change: tunnels stop on Lock. Today they keep running while locked; after a switch they would hold local ports with no row in the new vault to stop them.

### Lock screen flow

- The last opened vault id sits in localStorage as `lynxterm:vault`. App start passes it to `vault_status`, so a remembered vault opens without a prompt, as today.
- A vault menu sits above the password field. Rows: each vault (cloud icon and Worker host for remote, laptop icon and "This device only" for local), a separator, "New local vault", "Join a remote vault".
- Picking a remembered vault opens it at once. Otherwise focus moves to the password field.
- Create and Join gain an optional Name field, shown only when a vault already exists, so first-run onboarding is unchanged. Back returns to Unlock.
- A new local vault goes through the usual setup after its recovery code (sync step, host import).
- "Forgot it? Use your recovery code" recovers the vault picked in the menu.

### Inside the app

- The sidebar Lock button shows the open vault's name when the device has more than one vault: "Lock Work".
- Settings -> Privacy: with other vaults present, "Erase this device" becomes "Remove this vault from this device". localStorage (settings, layout) is cleared only when the last vault goes.
- The sync schedule key becomes `lynxterm:syncNext:<id>`, so a vault you switch to pulls on its own schedule instead of inheriting the other vault's. The first vault keeps today's `lynxterm:syncNext`.

### Not doing

- Two vaults open at once.
- Several vaults on one Worker. A second remote vault means a second Worker, from the same Deploy button, with new names for its Worker, database and bucket.
- Rename, reorder or remove from the lock screen.

## 2. Passwords

Kind `password`, file `passwords.rs`.

```rust
#[derive(Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Password {
    id: String,
    name: String,
    username: String,
    url: String,
    note: String,
    /// Never in passwords_list; only password_reveal. Empty on save keeps stored one.
    #[serde(skip_serializing_if = "String::is_empty")]
    password: String,
    /// Fields from newer app versions. Kept: older app's save can't drop them.
    #[serde(flatten)]
    extra: serde_json::Map<String, serde_json::Value>,
}
```

- `passwords_list()`: every item with `password` blanked. Name, username, link and note aren't secret to the webview and travel like snippet text.
- `password_save(password)`: new id when empty; a blank `password` on an existing item keeps the stored one. Returns the id.
- `password_reveal(id)`: the only way a password reaches the webview. Refuses ids that aren't of kind `password`, so it can't read a host's saved password.
- `password_open(id)`: opens the item's link in the default browser. The URL is read from the vault, never taken from the webview, and must be `http` or `https`. `open_external` stays limited to its three sites.

These are the rules host passwords follow today (`hosts_list`, `host_password_reveal`).

UI: "Passwords" in the sidebar under Keychain.

- List: name, username underneath, link host as a badge. The filter matches name, username and link.
- Detail: Name; Username with copy; Password hidden with show, copy and generate; Link with open and copy; Note, a small plain text box; then Save. Delete asks first, like snippets.
- Generate: 24 random bytes as base64url, 32 characters. `newEnrollToken` already does exactly this; it gets renamed to `randomToken` and serves both.
- One link per password. More links, or one-time codes, wait until asked for.

## 3. Notes

Kind `note`, file `notes.rs`, the snippets pattern:

```rust
#[derive(Serialize, Deserialize)]
pub struct Note {
    #[serde(default)]
    id: String,
    name: String,
    body: String,
    /// Fields from newer app versions (image refs). Kept: older app's save can't drop them.
    #[serde(flatten)]
    extra: serde_json::Map<String, serde_json::Value>,
}

crate::kind_commands!(notes_list, note_save(note): Note, KIND);
```

UI: "Notes" under Passwords. Plain text in a monospace editor with an explicit Save, like Snippets. Sorted by name through `vaultList`. Copy, Duplicate, Delete in the header.

### Images in notes (phase 2)

Text notes ship first. Images stay out of `vault.json` and out of D1:

- `vault.json` is rewritten whole on every save, history and activity lines included. Images inside it would make every write bigger and every unlock slower.
- D1 caps a row at 2 MB, and the Worker parses every `sealed` value in 500-item pull pages. With images in them, those pages would blow the free plan's 10 ms of CPU per request.

Design, on R2:

- Each image is an immutable file sealed on the device with the vault key (XChaCha20-Poly1305, AAD `lynxterm/v1/blob/<id>`) under a random id. Its name and type live in the note, which is encrypted like any item. R2 holds only ciphertext under that id; the Worker never sees a key, a name or a picture.
- Locally the sealed file sits in `<vault id>.blobs/`, beside the vault, not inside it.
- The note keeps references: `images: Vec<NoteImage { id, name, mime, size }>`. Text edits never touch image bytes, and a conflict copy of a note shares the same files.
- The Worker gets `PUT`, `GET`, `DELETE /v1/blob/:id` on an optional R2 binding `BLOBS`. Bodies stream straight between the request and R2: no JSON, almost no CPU, nothing buffered. Without the binding these routes answer 501.
- On a synced vault an image uploads right after it's added, or on the next sync if the device is offline. Other devices download an image the first time its note opens there, then keep the sealed file. On a local vault images stay on the device.
- Paste or drop an image into a note. Originals are kept, with no shrinking step. Images show as a thumbnail strip under the text; clicking one opens it full size.
- An image leaves R2 only when you remove it, or its note, in the app, and no other note on this device points at it. There's no background sweep, so a device on an older app can't trigger a delete.

R2 is in the default deploy:

- `wrangler.jsonc` gains `"r2_buckets": [{ "binding": "BLOBS", "bucket_name": "lynxterm-blobs" }]` next to the D1 line. The Deploy button creates the bucket, so a Worker deployed after phase 2 has images from the start with no extra step.
- The cost: R2 has to be turned on once per Cloudflare account, in the dashboard, before deploying, and Cloudflare may ask for a payment method there even on the free tier. With R2 off the deploy fails ("Please enable R2 through the Cloudflare Dashboard"), so setup gets a step for it, below. Someone who won't turn R2 on can remove the `r2_buckets` line from their copy and commit: sync works, and notes show the Connect R2 message where images would go.
- `/v1/status` gains `images: true` when the Worker has a bucket. Old Workers don't send it, which reads as no bucket. The app already calls status on every start.
- Synced vault on a Worker without a bucket (deployed before phase 2, or R2 taken out): text notes work as usual. Where images get added, the note shows "Connect R2 to add images" instead of the Add image tile, and a pasted or dropped image gets the same message as a toast. Nothing is stored halfway, so no device holds images the others can't get.
- Settings, Sync: the Worker card gets an Images field, "Connected" or "Not connected" with a How to connect link, next to New devices.
- How to connect opens a dialog in the style of `NewDevicesDialog`: the steps below, Open Cloudflare, and Check again. The warning goes away once status says the Worker has a bucket.
- Local vaults have no Worker, so images there need no R2 and stay on the device.

Setup, in `SyncConnect.vue` (first run and Settings -> Sync) and the README: a new step before Deploy, "Turn on R2 in Cloudflare", with an Open Cloudflare button to the R2 page (`https://dash.cloudflare.com/?to=/:account/r2/overview`, already inside `open_external`'s list) and the line "Free up to 10 GB. Cloudflare may ask for a card." A badge "R2 lynxterm-blobs, bound as BLOBS" joins the D1 one.

Connecting R2 to a Worker deployed before phase 2, in the dialog and in the README:

1. In the Cloudflare dashboard, open R2 and turn it on.
2. In the repo the Deploy button created in your GitHub, replace `src/index.ts` with the latest one and add the `r2_buckets` line above to `wrangler.jsonc`, then commit. Workers Builds redeploys and creates the bucket. Add the line rather than replacing the file, so the names in that copy stay as they are.

Tried once on a test account before the README says so: the Deploy button with R2 on, and with it off (does the failed deploy leave a copy to edit?), step 2 on an old Worker, and a second deploy in the same account.

Limits:

- Per image: 50 MB. Uploads through a Worker top out around 100 MB, and sealing happens in memory in one pass. Bigger files would need chunked encryption and multipart uploads.
- Storage: R2's free tier is 10 GB-month, separate from D1's 500 MB, which stays for the vault itself.
- Not inline: a plain text box can't hold pictures between lines. Inline images need a rich text editor, a new dependency and a much bigger change.
- Offline, an image this device hasn't downloaded yet shows as a placeholder.
- Cloudflare sees each file's size and upload time, as it does for items today.
- No version bump. Old Workers and Workers without a bucket keep syncing everything else; the app never calls `/v1/blob` on them.

Files for phase 2: `vault.rs` (blob files), `sync.rs`, `notes.rs`, `apps/vault-worker/src/index.ts`, `apps/vault-worker/wrangler.jsonc`, `NotesView.vue`, `useSync.ts`, `SyncPanel.vue`, `SyncConnect.vue`, new `ConnectR2Dialog.vue`, `README.md` (R2 step in setup, connecting R2 to an older Worker, updating a Worker).

## Sync

- New row in Settings -> Sync: "Passwords & notes", kinds `password` and `note`, default every hour.
- Worker: no change, `VERSION` stays 1. Older app versions keep unknown kinds in the file untouched and never list them.

## Installed users

Phase 1 changes nothing on the Worker, so installed Workers keep working as they are.

- An existing `vault.json` and its keyring entry open exactly as today.
- A device still on an older app stores password and note items untouched and shows them once it updates.
- Password and note structs keep fields they don't know (`#[serde(flatten)] extra`), and the webview saves back the whole object it got. A note edited on an older app can't drop image references, or later password fields, that a newer app added.
- The one behavior change: Lock stops tunnels.

Phase 2 asks a Worker deployed before it for an update only when someone adds an image to a synced vault; everything else keeps working on the Worker they have. New installs after phase 2 turn on R2 before deploying and need nothing more. Installed Workers have no update path today: the Deploy button copied the Worker into the user's own GitHub repo, which doesn't follow this one, and the app's "Your Worker is out of date" error gives no steps. Phase 2 adds an "Update your Worker" README section and points that error at it.

## Files

- Rust: `vault.rs`, `sync.rs`, `forwards.rs`, `ssh.rs`, `metrics.rs`, `main.rs`, new `passwords.rs`, new `notes.rs`.
- Webview: `app.vue`, `VaultScreen.vue`, `EraseDevice.vue`, new `PasswordsView.vue`, new `NotesView.vue`, new `usePasswords.ts`, new `useNotes.ts`, `useSync.ts`, `useSettings.ts` (`View`), `useOnboarding.ts` (`randomToken`), `dev-mock.client.ts`.
- `README.md`: one feature line.

## Checks

- `vault.rs` test: `vault.json` and `vault-x.json` are listed; `vault.json.tmp` and other files are skipped; `../x` and `x` are refused as ids.
- `passwords.rs` test: the list carries no password, a blank save keeps it, reveal refuses a host id, open refuses `file:` and `javascript:` links.
- `notes.rs` test: a field the struct doesn't know survives a save.
- Dev mock: `?vault=locked` shows two vaults, one remembered.

## Order

1. Vault ids, listing and the lock reset in Rust, with tests.
2. Lock screen menu and create or join from the lock screen, with the mock.
3. Passwords.
4. Notes.
5. Sync row and README.
6. Images in notes: R2 in the default deploy, the setup step, and the README steps for connecting R2 to an older Worker and updating a Worker.

## To confirm

1. Lock stops tunnels. A clean switch needs it.
2. Passwords hold name, username, password, one link and a short note. One-time codes wait until asked for.
3. Notes stand alone. Linking a note to a host so it shows on the host page waits until asked for.
