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

// Quantifiers bounded or after a fixed prefix: server text is untrusted, an unbounded one
// backtracks for seconds on a long line and freezes the window.
const SECRETS: [RegExp, string][] = [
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
  [/(\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@]{1,100}:)[^\s@/]{1,200}@/gi, "$1[redacted]@"],
  // Starts at the word, not before it: DB_ in DB_PASSWORD stays. [ \t] not \s: "Password:"
  // prompt must not take next line.
  [
    /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)[\w.-]{0,30}["']?[ \t]{0,5}[:=][ \t]{0,5})(["']?)[^\s"',;]+\2/gi,
    "$1$2[redacted]$2",
  ],
];

/** Private keys and common tokens. Saved passwords: Rust, which has them. */
export const hideSecrets = (text: string) =>
  SECRETS.reduce((t, [re, to]) => t.replace(re, to), text);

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
  log: `How the user adds a log: Logs page, New log, pick a saved host, type the file path (~/ works), Open. Lynxterm runs tail -n 1000 -F on the file over the user's SSH login, without sudo, and folds repeated and similar lines into patterns.

- Files only. For journald, suggest a service with a logs() function that runs journalctl, or a file the program writes.
- The SSH user must be able to read the file. On Debian and Ubuntu, /var/log/syslog and /var/log/auth.log need the adm group: sudo usermod -aG adm "$USER", then reconnect.
- Common paths: /var/log/syslog, /var/log/auth.log, /var/log/nginx/access.log, /var/log/nginx/error.log.
- Once a log is open, the user can press Share on it so you can read it with read_log.`,
  snippet: `A snippet is a saved command with a name, synced to the user's other devices. How the user adds one: Snippets page, New snippet, Name and Command. They run it in the focused terminal from the Snippets panel in the terminal tools: Lynxterm types the command and presses Enter, so keep it to one line, joined with && if needed.`,
};
