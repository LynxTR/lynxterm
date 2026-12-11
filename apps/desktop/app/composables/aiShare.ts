import { SERVICE_FUNCTIONS } from "./serviceFile";

type BufferLike = {
  length: number;
  getLine(
    y: number,
  ): { isWrapped: boolean; translateToString(trimRight?: boolean): string } | undefined;
};

/** Last `lines` rows as text, wrapped rows joined, blank rows below cursor dropped. */
export function screenText(b: BufferLike, lines: number) {
  const rows: string[] = [];
  let tail = "";
  for (let y = b.length - 1; y >= 0 && rows.length < lines; y--) {
    const line = b.getLine(y);
    if (!line) continue;
    // Untrimmed: wrap point may fall on a space.
    tail = line.translateToString() + tail;
    if (line.isWrapped && y > 0) continue;
    const row = tail.trimEnd();
    tail = "";
    if (row || rows.length) rows.push(row);
  }
  return rows.reverse().join("\n");
}

/** Rows `from` up to `to`, wrapped rows joined. */
export function rangeText(b: BufferLike, from: number, to: number) {
  const rows: string[] = [];
  for (let y = Math.max(0, from); y < Math.min(to, b.length); y++) {
    const line = b.getLine(y);
    if (line?.isWrapped && rows.length) rows[rows.length - 1] += line.translateToString();
    else if (line) rows.push(line.translateToString());
  }
  return rows.map((r) => r.trimEnd()).join("\n");
}

/** First and last `keep` lines. */
export function clip(text: string, keep = 20) {
  const lines = text.split("\n");
  if (lines.length <= keep * 2 + 1) return text;
  const cut = `[${lines.length - keep * 2} lines cut]`;
  return [...lines.slice(0, keep), cut, ...lines.slice(-keep)].join("\n");
}

/** A command from shell integration's marks (OSC 133 C, then D with exit status). */
export interface Ran {
  command: string;
  start: number;
  end?: number;
  exit: number | null;
  /** Secrets hidden, clipped; set at end. */
  output?: string;
  /** Output's first row while running; gone with its row once scrollback drops it. */
  from?: { line: number; isDisposed: boolean; dispose(): void };
}
const ranIn = new WeakMap<object, Ran[]>();
/** Per terminal, last 50. */
export function commandsOf(term: object) {
  if (!ranIn.has(term)) ranIn.set(term, []);
  return ranIn.get(term)!;
}

/** Why an AI-proposed command can't be shown, or "". One line: a newline would run a second
 *  command; invisible characters (bidi, zero-width) could make it read as something else. */
export function commandProblem(command: unknown) {
  if (typeof command !== "string" || !command.trim()) return "command: the command line to run";
  if (command.length > 2000) return "command: 2000 characters at most";
  if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(command))
    return "command: one line, no control or invisible characters. Join steps with &&.";
  return "";
}

const RISKY =
  /(?:^|[\s;&|(`"'])(rm|rmdir|shred|down|stop|kill|pkill|killall|drop|truncate|delete|prune|reboot|shutdown|poweroff|halt|mkfs(?:\.\w+)?|dd|wipefs|fdisk)(?=$|[\s;&|)"'])/gi;
/** `>` but not `>>`, `2>&1`, `>/dev/null`. */
const OVERWRITE = /(?:^|[^>&\d])\d?>(?![>&|])\s*(?!\/dev\/null(?:$|[\s;&|)]))[^\s;&|)]/;

/** Words that delete, stop or overwrite: the card warns about each. */
export function risks(command: string) {
  const words = [...command.matchAll(RISKY)].map((m) => m[1]!.toLowerCase());
  return [...new Set(words), ...(OVERWRITE.test(command) ? ["> overwrites a file"] : [])];
}

// Quantifiers bounded or after a fixed prefix: server text is untrusted, an unbounded one
// backtracks for seconds on a long line and freezes the window.
/** Value after `token=`, `api_key:`: shaped like one, not a count, code or word. */
const tokenLike = (v: string) =>
  v.length >= 8 && !/^\d+$/.test(v) && ((/\d/.test(v) && /[a-z]/i.test(v)) || v.length >= 20);
/** `token_len`, `password_expires_at`: about the secret, not it. */
const ABOUT =
  /(^|[_.-])(len|length|size|count|ttl|type|kind|exp|expiry|expires?(_?at|_?in)?|min|max)$/i;

const SECRETS: [RegExp, string | ((m: string, ...g: string[]) => string)][] = [
  // End line scrolled off below: hidden to end.
  [
    /-----BEGIN [A-Z0-9 ]{0,20}PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,20}PRIVATE KEY-----|$)/g,
    "[redacted private key]",
  ],
  // Start cut off above: END left alone is from a key, all before it is key.
  [/^[\s\S]*?-----END [A-Z0-9 ]{0,20}PRIVATE KEY-----/, "[redacted private key]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[redacted]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{22,})/g, "[redacted]"],
  [/\b(?:sk|rk)[-_][\w-]{20,}/g, "[redacted]"],
  [/\bxox[abposr]-[\w-]{10,}/g, "[redacted]"],
  [/\bAIza[\w-]{35}/g, "[redacted]"],
  [/\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g, "[redacted]"],
  [/\b(Bearer[ \t]+)[\w.~+/=-]{16,}/g, "$1[redacted]"],
  [
    /(\bauthorization["']?[ \t]{0,5}[:=][ \t]{0,5}["']?(?:(?:Basic|Bearer|Token|Digest)[ \t]+)?)[^\s"',;]{8,}/gi,
    "$1[redacted]",
  ],
  [/(\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@]{1,100}:)[^\s@/]{1,200}@/gi, "$1[redacted]@"],
  // Starts at the word, not before it: DB_ in DB_PASSWORD stays. [ \t] not \s: "Password:"
  // prompt must not take next line. Passwords hidden whatever they look like; token and key
  // values only when shaped like one, so `token_len=5` and `token: 401` stay.
  [
    /((password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)([\w.-]{0,30})["']?[ \t]{0,5}[:=][ \t]{0,5})(["']?)([^\s"',;]+)\4/gi,
    (m, head, name, about, q, value) =>
      ABOUT.test(about!) || (/^(token|api|access)/i.test(name!) && !tokenLike(value!))
        ? m
        : `${head}${q}[redacted]${q}`,
  ],
];

/** Private keys and common tokens. Saved passwords: Rust, which has them. */
export const hideSecrets = (text: string) =>
  SECRETS.reduce(
    (t, [re, to]) => (typeof to === "string" ? t.replace(re, to) : t.replace(re, to)),
    text,
  );

/** Margin lines read past the window: a key it cuts through is hidden whole first. */
export const MARGIN = 200;
/** Last `n` lines of `text` (read with MARGIN extra), secrets hidden. */
export const hiddenTail = (text: string, n: number) =>
  hideSecrets(text).split("\n").slice(-n).join("\n");

export const GUIDES: Record<string, string> = {
  service: `A Lynxterm service is a small POSIX sh file Lynxterm runs over the user's SSH login, as that user. Nothing stays running on the server.

How the user adds one: Services page, New service, fill the fields, then switch Code to Raw file and paste the file. Give them each field and the file.

Fields, typed in the form (not in the file):
- Name, like Docker
- Description: one line
- Check on connect: yes or no, runs detect then check when a terminal connects
- Check every: off or a number of minutes, while Lynxterm is open
- Alert text: shown when check warns or fails, why it matters
- Fix button label, like Restart Docker

File layout:
# shared: variables and helpers
DIR=$HOME/.local/thing
detect() {
command -v thing >/dev/null || return 1
thing --version
}
check() {
thing status >/dev/null || { echo "thing is down"; return 2; }
echo "running"
}
"$@"

Rules:
- detect() is required; the rest are optional. Only these names: ${SERVICE_FUNCTIONS.map((f) => f.name).join(", ")}.
- Shared variables and helpers go first. After them, only functions: \`name() {\` on its own line, the body, then \`}\` alone at the start of a line. The file ends with "$@".
- Background functions (detect, preflight, check) run with no terminal: no sudo, no prompts, quick and read only. The others run in a new terminal tab, where sudo can ask for a password.
- Plain POSIX sh, since Debian and Ubuntu run dash: no [[ ]], no function keyword, . not source, >file 2>&1 not &>, no <<<, printf not echo -e, = not == inside [ ].
- return, never exit, inside functions.

Functions:
${SERVICE_FUNCTIONS.map((f) => `- ${f.name}: ${f.hint}. Example:\n${f.example.replace(/^/gm, "    ")}`).join("\n")}`,
  log: `How the user adds a log: Logs page, New log, pick a saved host and a source, Open. Lynxterm reads over the user's SSH login, without sudo, and folds repeated and similar lines into patterns. Nothing on the server changes.

Sources:
- File: a path (~/ works), never a command. Lynxterm runs tail -n 1000 -F on it.
- Docker: a Compose project and its services (empty for all), or one container name without a project. Lynxterm runs docker compose logs -f (or docker logs -f) with timestamps, and runs it again when it exits, so it keeps following containers a deploy recreates. Works with any log driver docker logs can read, local included: no file or nohup needed. The SSH user needs Docker access (docker group, or root).
- Swarm: a stack and its services, short or full name like api or shop_api (empty for all), or service names without a stack, like shop_api. Lynxterm runs docker service logs -f with timestamps, one per service, so every replica on every node shows, and runs it again when it exits. The host must be a Swarm manager node (elsewhere Lynxterm shows an error line saying so), and the SSH user needs Docker access.
- Journal: a systemd unit, like nginx.service. Lynxterm runs journalctl -f -u.

- The SSH user must be able to read the source. On Debian and Ubuntu, /var/log/syslog and /var/log/auth.log need the adm group: sudo usermod -aG adm "$USER", then reconnect.
- Common paths: /var/log/syslog, /var/log/auth.log, /var/log/nginx/access.log, /var/log/nginx/error.log.
- Once a log is open, the user can press Share on it so you can read it with read_log. One log is shared at a time.`,
  snippet: `A snippet is a saved command with a name, synced to the user's other devices. How the user adds one: Snippets page, New snippet, Name and Command. They run it in the focused terminal from the Snippets panel in the terminal tools: Lynxterm types the command and presses Enter, so keep it to one line, joined with && if needed.`,
};
