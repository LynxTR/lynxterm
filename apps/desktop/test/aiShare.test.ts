import { expect, test } from "vite-plus/test";
import { GUIDES, hiddenTail, hideSecrets, screenText } from "../app/composables/aiShare";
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
  expect(hideSecrets('"api_key": "abc123",')).toBe('"api_key": "[redacted]",');
  expect(hideSecrets("--token abc")).toBe("--token abc");
  expect(hideSecrets("GITHUB_TOKEN='x1'")).toBe("GITHUB_TOKEN='[redacted]'");
  expect(hideSecrets("postgres://app:s3cret@db:5432/x")).toBe(
    "postgres://app:[redacted]@db:5432/x",
  );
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
