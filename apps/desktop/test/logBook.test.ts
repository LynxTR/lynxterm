import { expect, test } from "vite-plus/test";
import { logBook, mask, parseLine, spark, toEpoch } from "../app/composables/logBook";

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
