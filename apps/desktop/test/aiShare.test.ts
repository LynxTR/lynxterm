import { expect, test } from "vite-plus/test";
import {
  clip,
  commandProblem,
  GUIDES,
  hiddenTail,
  hideSecrets,
  rangeText,
  risks,
  screenText,
} from "../app/composables/aiShare";
import {
  lintServiceFile,
  parseServiceFile,
  SERVICE_FUNCTIONS,
} from "../app/composables/serviceFile";

const buffer = (rows: [string, boolean?][]) => ({
  length: rows.length,
  getLine: (y: number) =>
    rows[y] && {
      isWrapped: !!rows[y][1],
      translateToString: (trim?: boolean) => (trim ? rows[y]![0].trimEnd() : rows[y]![0]),
    },
});

test("joins wrapped rows and drops blank rows below the cursor", () => {
  const b = buffer([
    ["$ echo one two   "],
    ["three   ", true],
    ["$ ls     "],
    ["         "],
    ["a  b     "],
    ["$        "],
    ["         "],
    ["         "],
  ]);
  expect(screenText(b, 100)).toBe("$ echo one two   three\n$ ls\n\na  b\n$");
  expect(screenText(b, 2)).toBe("a  b\n$");
});

test("keeps a wrapped row whose start scrolled away", () => {
  expect(screenText(buffer([["rest of it", true], ["$ "]]), 10)).toBe("rest of it\n$");
});

test("hides private keys, even with the end cut off", () => {
  const key =
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaA\nAAAA\n-----END OPENSSH PRIVATE KEY-----";
  expect(hideSecrets(`$ cat id\n${key}\n$`)).toBe("$ cat id\n[redacted private key]\n$");
  expect(hideSecrets("-----BEGIN RSA PRIVATE KEY-----\nMIIE\nMore")).toBe("[redacted private key]");
  expect(hideSecrets("-----BEGIN PUBLIC KEY-----")).toBe("-----BEGIN PUBLIC KEY-----");
});

test("hides common tokens", () => {
  const cases = [
    "AKIAIOSFODNN7EXAMPLE",
    `ghp_${"a".repeat(36)}`,
    `github_pat_${"B".repeat(30)}`,
    `sk-ant-api03-${"x".repeat(30)}`,
    `sk_live_${"4".repeat(24)}`,
    "xoxb-1234567890-abcdef",
    `AIza${"Q".repeat(35)}`,
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N",
  ];
  for (const c of cases) expect(hideSecrets(`x ${c} y`)).toBe("x [redacted] y");
  expect(hideSecrets(`Authorization: Bearer ${"t".repeat(40)}`)).toBe(
    "Authorization: Bearer [redacted]",
  );
});

test("hides values given to secret-looking names and URL passwords", () => {
  expect(hideSecrets("DB_PASSWORD=hunter2 next")).toBe("DB_PASSWORD=[redacted] next");
  expect(hideSecrets('"api_key": "f3a9c1e07b2d4e65",')).toBe('"api_key": "[redacted]",');
  expect(hideSecrets("--token abc")).toBe("--token abc");
  expect(hideSecrets("GITHUB_TOKEN='x1y2z3w4v5'")).toBe("GITHUB_TOKEN='[redacted]'");
  expect(hideSecrets(`SESSION_TOKEN=${"q".repeat(24)}`)).toBe("SESSION_TOKEN=[redacted]");
  expect(hideSecrets("pwd=12")).toBe("pwd=[redacted]");
  expect(hideSecrets("Authorization: Basic dXNlcjpwYXNzd29yZA==")).toBe(
    "Authorization: Basic [redacted]",
  );
  expect(hideSecrets("postgres://app:s3cret@db:5432/x")).toBe(
    "postgres://app:[redacted]@db:5432/x",
  );
});

test("leaves numbers, codes and words after token-ish names alone", () => {
  for (const text of [
    "panel turnstile: no usable token token_len=0",
    "token_len=1234567890",
    'ERROR webauth: logto exchange failed err="token: 400 invalid_grant"',
    "token: expired",
    "access_key_count=3",
    "password_expires_at=2026-12-10",
    "api_key=missing",
    "Basic authentication required",
  ])
    expect(hideSecrets(text)).toBe(text);
});

test("leaves prompts and ordinary text alone", () => {
  const text = "[sudo] password for lynx:\nPassword:\nls -la\ntask-runner-is-a-long-name ok";
  expect(hideSecrets(text)).toBe(text);
});

test("service guide's example is a valid service file", () => {
  const guide = GUIDES.service!;
  const example = guide.slice(guide.indexOf("# shared"), guide.indexOf('"$@"') + 4);
  const parts = parseServiceFile(example);
  expect(parts).not.toHaveProperty("error");
  expect(lintServiceFile(example)).toEqual([]);
  for (const f of SERVICE_FUNCTIONS) expect(guide).toContain(`- ${f.name}: `);
});

test("hides a key whose start the window cut off", () => {
  const cut =
    "AAAAb3BlbnNzaC1rZXktdjEAAAAA\nQyNTUxOQAAACBhc2Rm\n-----END OPENSSH PRIVATE KEY-----\n$ ls";
  expect(hideSecrets(cut)).toBe("[redacted private key]\n$ ls");
  const key = [
    "-----BEGIN OPENSSH PRIVATE KEY-----",
    "b3Bl",
    "QyNT",
    "-----END OPENSSH PRIVATE KEY-----",
  ];
  const text = ["$ cat id", ...key, "$ ls"].join("\n");
  // Window of 3 lines starts inside the key: read with margin, nothing of it shows.
  expect(hiddenTail(text, 3)).toBe("$ cat id\n[redacted private key]\n$ ls");
  expect(hiddenTail(text, 2)).toBe("[redacted private key]\n$ ls");
});

test("long hostile lines stay fast", () => {
  const lines = [
    `GET /?${"token.".repeat(1400)} HTTP/1.1`,
    `x${"a://b:".repeat(1400)}`,
    "-----BEGIN ".repeat(800),
    `${"password".repeat(1000)}=`,
  ];
  const start = performance.now();
  for (const l of lines) hideSecrets(l);
  expect(performance.now() - start).toBeLessThan(200);
});

test("command output: rows in range, wrapped joined, long output clipped", () => {
  const b = buffer([["$ make"], ["one  "], ["two", true], ["three"], ["$ "]]);
  expect(rangeText(b, 1, 4)).toBe("one  two\nthree");
  expect(rangeText(b, -5, 99)).toBe("$ make\none  two\nthree\n$");
  const long = Array.from({ length: 100 }, (_, i) => `l${i}`).join("\n");
  expect(clip(long, 2)).toBe("l0\nl1\n[96 lines cut]\nl98\nl99");
  expect(clip("a\nb\nc", 1)).toBe("a\nb\nc");
});

test("proposed commands: one visible line only", () => {
  expect(commandProblem("docker compose -p shop ps")).toBe("");
  for (const bad of [
    "",
    "  ",
    42,
    "ls\nrm -rf /",
    "ls\rrm -rf /",
    "echo \u202egnp.exe",
    "rm\u200b -rf",
    "a\x1b[2K",
    "x".repeat(2001),
  ])
    expect(commandProblem(bad)).not.toBe("");
});

test("proposed commands: risky words and overwriting redirects flagged", () => {
  expect(risks("docker compose -p shop logs --tail 50 web")).toEqual([]);
  expect(risks("docker compose ps 2>&1 | grep web >/dev/null")).toEqual([]);
  expect(risks("journalctl -u nginx >> ~/n.log")).toEqual([]);
  expect(risks("sudo rm -rf /tmp/x && docker compose down")).toEqual(["rm", "down"]);
  expect(risks("systemctl stop nginx; kill -9 12")).toEqual(["stop", "kill"]);
  expect(risks('psql -c "DROP TABLE users"')).toEqual(["drop"]);
  expect(risks("docker compose logs > /root/x.log 2>&1")).toEqual(["> overwrites a file"]);
  expect(risks("echo a>b")).toEqual(["> overwrites a file"]);
  expect(risks("rmdir-helper --stop-words")).toEqual([]);
});
