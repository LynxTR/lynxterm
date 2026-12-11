import { expect, test } from "vite-plus/test";
import {
  service,
  countSince,
  logBook,
  mask,
  parseLine,
  spark,
  toEpoch,
  values,
} from "../app/composables/logBook";

const now = Date.UTC(2026, 11, 8, 9, 30);

test("masks variables, keeps words with digits", () => {
  expect(mask("connect ECONNREFUSED 10.0.5.2:5432 v1 ssh2")).toBe(
    "connect ECONNREFUSED <ip>:<num> v1 ssh2",
  );
  expect(mask("GET /v1/orders status=200 in 41ms id 3f6c1a2e-8b0d-4f7e-9a51-2c4d8e6b7f10")).toBe(
    "GET <path> status=<num> in <num>ms id <uuid>",
  );
});

test("reads stamps and levels, server zone applied", () => {
  expect(toEpoch("2026-12-08 09:00:00", 60, now)).toBe(Date.UTC(2026, 11, 8, 8));
  expect(toEpoch("2026-12-08T09:00:00.123456Z", 60, now)).toBe(Date.UTC(2026, 11, 8, 9, 0, 0, 123));
  expect(toEpoch("Dec  8 09:10:00", 0, now)).toBe(Date.UTC(2026, 11, 8, 9, 10));
  expect(toEpoch("2026-12-09 09:00:00", 0, now)).toBe(now);
  const newYear = Date.UTC(2027, 0, 1, 0, 5);
  expect(toEpoch("Dec 31 23:59:00", 0, newYear)).toBe(Date.UTC(2026, 11, 31, 23, 59));
  expect(toEpoch("23:59:00", 0, newYear)).toBe(Date.UTC(2026, 11, 31, 23, 59));
  expect(parseLine("2026-12-08T09:24:51Z INFO request done", 0, now)).toMatchObject({
    level: "info",
    text: "request done",
  });
  expect(parseLine("2026/12/08 09:24:51 [error] 12#0: open() failed", 0, now)).toMatchObject({
    level: "error",
    text: "12#0: open() failed",
  });
  const access = parseLine(
    '10.0.4.1 - - [08/Dec/2026:09:24:51 +0100] "GET /?level=error HTTP/1.1" 200 5',
    0,
    now,
  );
  expect(access).toMatchObject({ at: Date.UTC(2026, 11, 8, 8, 24, 51), level: "info" });
  const bad = parseLine('1.2.3.4 - - [08/Dec/2026:09:24:51 +0000] "GET / HTTP/1.1" 502 0', 0, now);
  expect(bad.level).toBe("error");
  expect(parseLine("[2026-12-08 09:00:00] production.ERROR: Oops", 0, now).level).toBe("error");
  expect(parseLine("tail: cannot open 'x' for reading: Permission denied", 0, now).level).toBe(
    "error",
  );
});

test("folds similar lines, strict keeps them apart", () => {
  const book = logBook();
  book.push("+0000", now);
  book.push("09:29:01 INFO user maria signed in from 81.22.140.7", now);
  book.push("09:29:02 INFO user ken signed in from 10.0.4.1", now);
  book.push("09:29:03 ERROR user ken signed in from 10.0.4.1", now);
  book.push("    at login (auth.js:1:1)", now);
  expect(book.total).toBe(3);
  expect(book.groups.map((g) => [g.level, g.tokens.join(" "), g.count])).toEqual([
    ["info", "user <*> signed in from <ip>", 2],
    ["error", "user ken signed in from <ip>", 1],
  ]);
  expect(book.lines.at(-1)!.more).toEqual(["    at login (auth.js:1:1)"]);
  expect(book.groups[1]!.trace).toBe(1);
  expect(spark(book.groups[0]!, now).slice(-2)).toEqual([2, 0]);

  book.regroup(1);
  expect(book.groups.map((g) => g.count)).toEqual([1, 1, 1]);
  expect(book.groups[2]!.trace).toBe(1);
});

test("zone line may follow shell startup noise", () => {
  const book = logBook();
  book.push("Welcome to the server", now);
  book.push("+0100", now);
  book.push("2026-12-08 09:00:00 INFO x", now);
  expect(book.total).toBe(2);
  expect(book.lines.at(-1)!.at).toBe(Date.UTC(2026, 11, 8, 8));
});

test("wildcards count as differences, so templates can't drift loose", () => {
  const book = logBook(0.7);
  book.push("job a done in queue x now", now);
  book.push("job b done in queue y now", now);
  book.push("job c done in queue z now", now);
  book.push("job d failed in queue z now", now);
  expect(book.groups.map((g) => [g.tokens.join(" "), g.count])).toEqual([
    ["job <*> done in queue <*> now", 3],
    ["job d failed in queue z now", 1],
  ]);
});

const fold = (lines: string[], at = now) => {
  const book = logBook();
  for (const l of lines) book.push(l, at);
  return book;
};
const shape = (book: ReturnType<typeof logBook>) =>
  book.groups.map((g) => [g.level, g.tokens.join(" "), g.count]);

test("levels: pino, string levels, logfmt, nginx, Go, plain words", () => {
  const cases: [string, string][] = [
    ['web-2-1  | {"level":50,"time":1765324800000,"pid":28,"msg":"render failed"}', "error"],
    ['web-1  | {"level":40,"msg":"slow"}', "warn"],
    ['{"level":30,"msg":"err is fine here"}', "info"],
    ['{"level":"ERROR","msg":"x"}', "error"],
    ['{"severity":"warning","message":"x"}', "warn"],
    ['{"lvl":"dpanic","msg":"x"}', "error"],
    ['{"level":3,"short_message":"gelf"}', "error"],
    ["time=2026-12-10T12:00:00Z level=error msg=boom", "error"],
    ["2026/12/10 12:00:00 [crit] 7#7: out of fds", "error"],
    ["2026/12/10 12:00:00 [emerg] 7#7: bind() failed", "error"],
    ["2026/12/10 12:00:00 WARN msg key=val", "warn"],
    ["api-1  | 2026/12/10 12:00:00 WARN slow query ms=900", "warn"],
    ["[qwik] QWIK ERROR Error: Code(Q-13)", "error"],
    ["panic: runtime error: index out of range [5] with length 3", "error"],
  ];
  for (const [line, level] of cases)
    expect([line, parseLine(line, 0, now).level]).toEqual([line, level]);
});

test("JSON record: source kept, time read, text from fields", () => {
  const p = parseLine(
    'web-2-1  | {"level":30,"time":1765324800000,"req":{"method":"GET","url":"/manifest.json?v=3&token=x"},"res":{"statusCode":404},"msg":"request completed"}',
    0,
    now,
  );
  expect(p).toMatchObject({
    source: "web-2-1",
    at: 1765324800000,
    level: "info",
    text: "GET /manifest.json?<*> 404 request completed",
    lit: 2,
  });
  const err = parseLine(
    '{"level":50,"msg":"handler failed","err":{"type":"TypeError","message":"x is undefined"}}',
    0,
    now,
  );
  expect(err.text).toBe("handler failed TypeError: x is undefined");
  // Docker's stamp wins: UTC, exact.
  const stamped = parseLine(
    'web-1  | 2026-12-08T09:00:00.123456789Z {"level":50,"time":1,"msg":"x"}',
    0,
    now,
  );
  expect(stamped).toMatchObject({ at: Date.UTC(2026, 11, 8, 9, 0, 0, 123), level: "error" });
  expect(parseLine('{"level":50,"pid":1}', 0, now)).toMatchObject({
    level: "error",
    text: '{"level":50,"pid":1}',
  });
});

test("status stays literal, same pattern across containers, values kept", () => {
  const line = (src: string, url: string, status: number) =>
    `${src}  | {"level":30,"req":{"method":"GET","url":"${url}"},"res":{"statusCode":${status}},"msg":"request completed"}`;
  const book = fold([
    line("web-1", "/manifest.json", 404),
    line("web-2-1", "/manifest.json", 404),
    line("web-1", "/home", 200),
    line("web-2-1", "/about", 200),
    line("web-1", "/manifest.json", 404),
  ]);
  expect(shape(book)).toEqual([
    ["info", "GET <path> 404 request completed", 3],
    ["info", "GET <path> 200 request completed", 2],
  ]);
  const g = book.groups[0]!;
  expect([...g.sources]).toEqual([
    ["web-1", 2],
    ["web-2-1", 1],
  ]);
  const mine = book.lines.filter((e) => e.group === g);
  expect(values(g, mine)).toEqual([{ t: "<path>", top: [["/manifest.json", 3]], more: 0 }]);
});

test("swarm: stamp first, then task and node", () => {
  expect(
    parseLine('2026-12-08T09:00:00.5Z shop_web.1@node1    | {"level":50,"msg":"x"}', 0, now),
  ).toMatchObject({
    at: Date.UTC(2026, 11, 8, 9, 0, 0, 500),
    level: "error",
    source: "shop_web.1@node1",
  });
  expect(
    parseLine("2026-12-08T09:00:00Z shop_agent.x7k2m9q4w1e8r5t3y6u0i2o4p@node-2.lan | ok", 0, now),
  ).toMatchObject({ text: "ok", source: "shop_agent.x7k2m9q4w1e8r5t3y6u0i2o4p@node-2.lan" });
  // Plain docker logs line that looks like one: body kept.
  expect(parseLine("2026-12-08T09:00:00Z john.doe@example.com | login ok", 0, now)).toMatchObject({
    source: "",
  });
  const book = fold([
    '2026-12-08T09:00:00Z shop_web.1@node1    | {"level":50,"msg":"render failed"}',
    "2026-12-08T09:00:00Z shop_web.2@node2    | GET / ok",
    "2026-12-08T09:00:00Z shop_web.1@node1    |     at fn (file:///app/x.js:1:2)",
  ]);
  expect(book.total).toBe(2);
  expect(book.lines[0]!.more).toHaveLength(1);
});

test("service: replicas summed, slot and node off", () => {
  expect(service("shop_web.1@node1")).toBe("shop_web");
  expect(service("shop_agent.x7k2m9q4w1e8r5t3y6u0i2o4p@node-2.lan")).toBe("shop_agent");
  expect(service("web-1")).toBe("web");
  expect(service("app_web_1")).toBe("app_web");
  expect(service("web-2-1")).toBe("web-2");
  const g = fold([
    "2026-12-08T09:00:00Z shop_web.1@node1    | GET / ok",
    "2026-12-08T09:00:00Z shop_web.2@node2    | GET / ok",
    "2026-12-08T09:00:00Z shop_db.1@node1    | GET / ok",
  ]).groups[0]!;
  expect([...g.services]).toEqual([
    ["shop_web", 2],
    ["shop_db", 1],
  ]);
});

test("stack traces fold into one record, per container", () => {
  const book = fold([
    'web-1  | {"level":50,"msg":"render failed"}',
    "web-1  |     at fn (file:///app/server/q-xxx.js:1:234)",
    "web-2-1  | GET / ok",
    "web-1  |     at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
    "web-1  |   [cause]: Error: socket hang up",
    "web-1  | }",
  ]);
  expect(book.total).toBe(2);
  // web-2-1 line between: web-1's frames still go to web-1's record.
  expect(book.lines[0]!.more).toHaveLength(4);
  expect(book.lines[1]!.more).toHaveLength(0);
  const plain = fold([
    "TypeError: x is undefined",
    "at handler (/app/x.js:10:3)",
    "    at next (/app/y.js:1:1)",
    "Caused by: boom",
  ]);
  expect(plain.total).toBe(1);
  expect(plain.lines[0]!.more).toHaveLength(3);
});

test("Go panic with goroutine dump is one record", () => {
  const book = fold([
    "api-1  | panic: runtime error: invalid memory address or nil pointer dereference",
    "api-1  | ",
    "api-1  | goroutine 1 [running]:",
    "api-1  | main.main()",
    "api-1  | \t/src/main.go:8 +0x1d",
    "api-1  | net/http.(*conn).serve(0xc000120000, {0x7a, 0xc0})",
    "api-1  | created by net/http.(*Server).Serve in goroutine 1",
    "api-1  | 2026/12/10 12:00:01 INFO started",
  ]);
  expect(shape(book).map((g) => g[0])).toEqual(["error", "info"]);
  expect(book.lines[0]!.more).toHaveLength(5);
  // Outside a dump, a call-looking line is its own record.
  expect(fold(["INFO x", "main.main()"]).total).toBe(2);
});

test("counts: backlog apart from new lines, since by line time", () => {
  const book = logBook();
  // Backlog from a day ago, then live lines appended after opening.
  book.push("+0000", now);
  book.push("2026-12-07 09:30:00 ERROR job failed", now);
  book.push("2026-12-08 09:00:00 ERROR job failed", now);
  book.push("2026-12-08 09:29:00 ERROR job failed", now + 6000);
  book.push("2026-12-08 09:29:30 ERROR job failed", now + 7000);
  const g = book.groups[0]!;
  expect(g).toMatchObject({ count: 4, newCount: 2, first: Date.UTC(2026, 11, 7, 9, 30) });
  expect(g.last).toBe(Date.UTC(2026, 11, 8, 9, 29, 30));
  expect(countSince(g, Date.UTC(2026, 11, 8, 9, 29))).toBe(2);
  expect(countSince(g, Date.UTC(2026, 11, 8))).toBe(3);
  expect(book.opened).toBe(now);
});

test("hostile lines stay fast", () => {
  const start = performance.now();
  fold([
    `${"a-1".repeat(3000)}  | x`,
    `{"level":50,"msg":"${"x ".repeat(5000)}"}`,
    `at ${"(".repeat(5000)}`,
    `${"x(".repeat(5000)})`,
  ]);
  expect(performance.now() - start).toBeLessThan(200);
});

test("values never show a secret split from its name", () => {
  const book = logBook();
  for (const t of ["9fK2aQ7xLm3Zp8Rt4Wn6", "Hc5vB1nM0qS9dF7gJ2kL"])
    book.push(`user ken auth Authorization: Bearer ${t} ok`, now);
  const g = book.groups[0]!;
  const hide = (s: string) => s.replace(/(Bearer )\S{16,}/, "$1[redacted]");
  const v = values(g, book.lines, hide);
  expect(v.map((x) => x.top)).toEqual([[["[redacted]", 2]]]);
});
