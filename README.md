<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/lynxterm-logo.svg">
  <img alt="Lynxterm" src="brand/lynxterm-logo-light.svg" width="320">
</picture>

An open-source SSH client with an encrypted vault that syncs through a Cloudflare Worker on your own account.

![Hosts with live monitoring](docs/screenshots/hosts.webp)

## Features

- SSH terminal with tabs you drag to reorder, split panes that can mix hosts, snippets and port forwarding
- Databases through the same SSH connection: PostgreSQL, CockroachDB, MySQL, MariaDB, SQLite and ClickHouse. Browse tables, run SQL, see how tables point at each other. Read-only until you turn writes on
- SFTP with download and upload progress, and copying files straight from one server to another
- Live server monitoring (CPU, memory, disk, load, network) with alert rules
- Logs: tail any file on a server live, with repeated and similar lines folded into patterns you can expand, search, filter by level or hide
- Hosts, groups, keys, known hosts and command history, all in one encrypted vault. Show or copy any private key once the vault is open
- Passwords and notes with images in the same vault, and separate vaults (say work and home) picked on the lock screen
- Imports hosts from `~/.ssh/config`, generates keys and installs them on your servers
- Services: see what's installed on each server, install Node, Bun, Deno, Rust, Go or PHP with one click, or write your own install and health-check scripts
- AI apps like Claude Code can read terminals, logs and query results you share, read only, to guide you
- Sync between your devices through your own Worker, on Cloudflare's free plan
- macOS, Windows and Linux

<table>
  <tr>
    <td><img src="docs/screenshots/terminal.webp" alt="Terminal with the monitor panel"></td>
    <td><img src="docs/screenshots/keychain.webp" alt="Keychain"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/forwards.webp" alt="Port forwarding"></td>
    <td><img src="docs/screenshots/sync.webp" alt="Sync settings"></td>
  </tr>
  <tr>
    <td><img src="docs/screenshots/passwords.webp" alt="Passwords"></td>
    <td><img src="docs/screenshots/notes.webp" alt="Notes with images"></td>
  </tr>
</table>

## Terminal and SFTP

![Two hosts in one tab, copying a file between them](docs/screenshots/sftp.webp)

- Drag a tab to reorder it. Drop it on the terminal to split it into the tab you're on, even when the two are different hosts. Each pane has a button to move it back to its own tab, and Ctrl+D (Cmd+D on macOS) adds another pane.
- In SFTP, a click selects a file. Double click, Enter or the download button saves it to your Downloads folder, with progress on the row and at the bottom.
- Pick a second open session under the file list and drag files between the two hosts. The copy streams through your computer, so the servers never need to reach each other. Files dropped from your desktop upload to whichever list you drop them on.
- Uploads and copies never overwrite a file that's already there.

## Services

A service is a small `sh` file with named functions: `detect`, `install`, `check`, `logs`, `fix`, `upgrade`, `uninstall`. Lynxterm runs them over your SSH login, so nothing stays running on the server. `detect` and `check` run in the background when you open a host; anything that needs `sudo` or shows output runs in its own terminal tab.

![Services editor](docs/screenshots/services.webp)

- Six built-ins ship with the app and install into the user's home with no sudo: Node.js LTS, Bun, Deno, Rust and Go use the official installers; PHP uses `apt` or `dnf`.
- Your own services live in the vault and sync. The editor locks the function lines, checks syntax with your local `sh`, and warns about bash-only syntax that breaks on Debian's `dash`.
- A failing `check` can offer a fix button, run on connect, or run on a schedule while the app is open. Exit codes say what happened: 0 ok, 1 warning, 2 critical.

## AI apps

Turn on Settings -> AI apps, then press Share in a terminal's tools or on an open log. Claude Code, Cursor and other apps that speak MCP can then read that terminal's text, its host's service results (versions, updates, health checks) and the log's folded patterns, and guide you while you run the commands yourself. They can't type into anything. When they suggest a new service, log or snippet, they follow Lynxterm's rules for it, so you can paste it in.

- The server listens on `127.0.0.1:7428` only and needs a token, shown in Settings with a ready `claude mcp add` line.
- Private keys, common API tokens and your saved passwords show as `[redacted]`. Anything else on screen goes to the AI app as is.
- A shared terminal includes what's already on screen and in its scrollback. Host names and log paths are sent; vault passwords, notes and keys never are.
- Sharing ends when you close the terminal, open another log, lock the vault or quit.

## Download

Get the installer for your system from [Releases](https://github.com/LynxTR/lynxterm/releases).

The macOS and Windows builds aren't signed with a paid certificate yet, so the first launch shows a warning:

- macOS: open System Settings -> Privacy & Security and click Open Anyway. If macOS says the app is damaged, run `xattr -cr /Applications/Lynxterm.app` once.
- Windows: on the SmartScreen prompt, click More info, then Run anyway.

## Sync

Sync runs through a Worker with a D1 database and an R2 bucket that you deploy to your own Cloudflare account. In the app, open Settings -> Sync, copy the enrolment token, turn on R2 in the Cloudflare dashboard, deploy, and paste the Worker's URL. Other devices join with the URL and your master password.

R2 keeps the images in your notes and is free up to 10 GB, though Cloudflare may ask for a payment method to turn it on. To deploy without it, remove the `r2_buckets` line from `wrangler.jsonc` in the repository the Deploy button creates; everything but images still syncs.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LynxTR/lynxterm/tree/main/apps/vault-worker)

Once all your devices are in, add a variable `NEW_DEVICES` set to `off` to the Worker on Cloudflare, so nobody else can try to sign in.

Coming from 0.x with a Worker already deployed? See [Upgrading to 2.0](docs/upgrade-2.0.md) to connect R2 for images.

### Update your Worker

When the app says your Worker is out of date, open the GitHub repository the Deploy button created for you (on Cloudflare: your Worker, Settings, Build), replace `src/index.ts` with the latest [`apps/vault-worker/src/index.ts`](apps/vault-worker/src/index.ts), and commit. Cloudflare deploys it in a minute or two. Leave `wrangler.jsonc` as it is unless a release asks you to add a line, as [2.0](docs/upgrade-2.0.md) does for R2.

## Security

Everything is encrypted on your devices before it leaves them. The Worker stores ciphertext, revision numbers and hashed device tokens, and R2 holds note images sealed the same way. It never sees your master password, your keys or your hostnames.

- Your master password goes through Argon2id (64 MiB, 3 passes) and gives a wrap key and a separate auth key. Only the auth key is sent, to prove the password.
- A random vault key encrypts every item with XChaCha20-Poly1305.
- A 160-bit recovery code is the only way back in if you forget the password. Recovering signs every other device out until it signs in with the new password.
- Wrong passwords get the network banned for a while, and too many from anywhere pause new sign-ins for an hour.

Found a security problem? Please report it privately through [GitHub security advisories](https://github.com/LynxTR/lynxterm/security/advisories/new) rather than in an issue.

## Build from source

You need Node.js 24, pnpm 11, Rust 1.90 or newer, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your system.

```bash
pnpm install
pnpm -C apps/desktop tauri dev     # run the app
pnpm -C apps/desktop tauri build   # build an installer
pnpm -C apps/desktop dev           # just the UI in a browser, with sample data
```

Tests:

```bash
pnpm test
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

To run the Worker locally, copy `apps/vault-worker/.dev.vars.example` to `.dev.vars` and run `pnpm -C apps/vault-worker dev`.

## Layout

- `apps/desktop`: the app, a Nuxt UI frontend with a Rust backend in `src-tauri`
- `apps/vault-worker`: the sync Worker (Cloudflare Workers, D1 and R2)
- `docs/upgrade-2.0.md`: what to do when upgrading from 0.x
- `brand`: logos
- `docs/screenshots`: the pictures in this README, taken from the sample data in `pnpm -C apps/desktop dev`

## License

[MIT](LICENSE)
