/** Live log lines folded into patterns: mask variables, exact key first, then same-length
 *  fuzzy merge (Drain without its tree). */
export const LEVELS = ["error", "warn", "info", "debug"] as const;
export type Level = (typeof LEVELS)[number];

export interface Group {
  id: number;
  level: Level;
  /** Template; `<*>` where merged lines differed. */
  tokens: string[];
  count: number;
  first: number;
  last: number;
  /** Lines per minute (epoch minute). */
  minutes: Map<number, number>;
  /** Appeared after opening, not in backlog. */
  fresh: boolean;
  /** Most continuation lines one entry had. */
  trace: number;
  /** Lines after opening, not backlog. */
  newCount: number;
  /** Token kept literal (HTTP status), -1 none: 200 and 404 never merge. */
  lit: number;
  /** Lines per source: compose `web-1`, swarm `shop_api.1@node1`. */
  sources: Map<string, number>;
  /** Lines per service, replicas summed: `web`, `shop_api`. */
  services: Map<string, number>;
}

export interface Entry {
  raw: string;
  at: number;
  /** Arrival time. */
  seen: number;
  level: Level;
  text: string;
  /** Folded continuation lines (stack trace). */
  more: string[];
  group: Group;
  /** Compose `web-1`, swarm `shop_api.1@node1`; "" for plain logs. */
  source: string;
  lit: number;
}

const MAX_LINES = 5000;
// ponytail: flat cap with an "other" bucket; LRU eviction if long sessions need it.
const MAX_GROUPS = 1000;
const MAX_SOURCES = 20;
const WARMUP = 5000;

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// Bounded quantifiers: lines are untrusted, one backtracking regex freezes the window.
/** `docker compose logs`: `web-1  | `, `app_web_1 | `. */
const PREFIX = /^([\w.-]{0,64}?[-_]\d{1,4})\s{1,40}\| ?/;
/** `docker service logs --no-task-ids`, after the stamp: `web.1@node1    | `, global `web.<25-char node id>@`. */
const TASK = /^([\w.-]{1,64}\.(?:\d{1,4}|[a-z0-9]{25})) {0,8}@([\w.-]{1,64})\s{1,40}\| ?/;
/** `docker logs --timestamps`: one space after, line's own indent kept. */
const DOCKER_STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z) /;
/** Rest of the record above: stack frames, causes, braces, Go goroutine dumps. */
const MORE =
  /^(\s|at \S.{0,300}:\d+\)?$|\[cause\]|Caused by:|\}|\{$|\.\.\. \d+ more|goroutine \d+ \[|created by )/;
/** Go frame, `main.main()`: only inside a panic dump, else any call-looking line folds. */
const GO_FRAME = /^[^\s(]{1,300}\(.{0,1000}\)$/;
const STAMPS = [
  /^\[?(\d{4}[-/]\d\d[-/]\d\d[T ]\d\d:\d\d:\d\d(?:[.,]\d+)?(?: ?(?:Z|UTC|GMT|[+-]\d\d:?\d\d))?)\]?\s*/,
  /^([A-Z][a-z]{2} +\d{1,2} \d\d:\d\d:\d\d)\s*/,
  /^\[?(\d\d:\d\d:\d\d(?:[.,]\d+)?)\]?\s*/,
];
/** Access log: `[08/Dec/2026:09:24:51 +0000]` anywhere. */
const CLF = /\[(\d\d)\/([A-Z][a-z]{2})\/(\d{4}):(\d\d:\d\d:\d\d) ([+-]\d{4})\]/;
const LEVEL =
  /(^|[\s[("'|=:.])(fatal|panic|crit(?:ical)?|emerg|alert|err(?:or)?|warn(?:ing)?|notice|info|log|debug|trace)(?=[\s\])"'|:,]|$)/i;
const MONTHS = "JanFebMarAprMayJunJulAugSepOctNovDec";
const MASKS: [RegExp, string][] = [
  [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>"],
  [/\d{1,3}(?:\.\d{1,3}){3}/g, "<ip>"],
  [/\b(?:0x[0-9a-f]+|(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{12,})\b/gi, "<hex>"],
  [/(^|[\s=(["'])\/[^\s"')\]]+/g, "$1<path>"],
  [/(^|[^\w.<])\d+(?:\.\d+)?/g, "$1<num>"],
];

const pad = (n: number | string) => String(n).padStart(2, "0");
const month = (m: string) => pad(MONTHS.indexOf(m) / 3 + 1);

/** Zone-less stamps are server time: `zone` is its UTC offset in minutes. */
export function toEpoch(stamp: string, zone: number, now: number) {
  const day = new Date(now + zone * 60_000).toISOString().slice(0, 10);
  const syslog = stamp.match(/^([A-Z][a-z]{2}) +(\d{1,2}) (.+)$/);
  const iso = syslog
    ? `${day.slice(0, 4)}-${month(syslog[1]!)}-${pad(syslog[2]!)}T${syslog[3]}`
    : /^\d\d:/.test(stamp)
      ? `${day}T${stamp}`
      : stamp
          .replace(/\//g, "-")
          .replace(/[ T]/, "T")
          .replace(",", ".")
          .replace(/ ?(UTC|GMT)$/, "Z")
          .replace(/ ?([+-]\d\d):?(\d\d)$/, "$1:$2");
  const fixed = iso.replace(/\.(\d{3})\d+/, ".$1").replace(",", ".");
  const zoned = /(Z|[+-]\d\d:\d\d)$/.test(fixed);
  let at = Date.parse(zoned ? fixed : `${fixed}Z`) - (zoned ? 0 : zone * 60_000);
  // No year or no date, and ahead of now: last year's December, or before midnight.
  if (at > now + 60_000 && syslog)
    at = new Date(at).setUTCFullYear(new Date(at).getUTCFullYear() - 1);
  else if (at > now + 60_000 && /^\d\d:/.test(stamp)) at -= 86_400_000;
  return Number.isNaN(at) || at > now + 60_000 ? now : at;
}

/** Source's service, slot and node off: `shop_api.1@node1`, `web-1`, `app_web_1`. */
export const service = (source: string) => source.replace(/(?:\.\w+)?@.*$|[-_]\d+$/, "");

/** Compose prefix, docker stamp, swarm task off, whitespace kept: continuation lines keep indent. */
function split(line: string) {
  const pre = line.match(PREFIX);
  let body = pre ? line.slice(pre[0].length) : line;
  const docker = body.match(DOCKER_STAMP);
  if (docker) body = body.slice(docker[0].length);
  const task = !pre && docker ? body.match(TASK) : null;
  if (task) body = body.slice(task[0].length);
  return { source: pre?.[1] ?? (task ? `${task[1]}@${task[2]}` : ""), stamp: docker?.[1], body };
}

/** fatal, panic, crit, emerg, alert, err(or), zap's dpanic: error. */
const wordLevel = (w: string): Level =>
  /^(f|p|c|em|a|er|dp)/i.test(w)
    ? "error"
    : /^w/i.test(w)
      ? "warn"
      : /^(d|t)/i.test(w)
        ? "debug"
        : "info";

/** pino, bunyan: 10 trace .. 60 fatal. Syslog 0..7, lower worse. */
const numLevel = (n: number): Level =>
  n < 10
    ? n <= 3
      ? "error"
      : n === 4
        ? "warn"
        : n === 7
          ? "debug"
          : "info"
    : n >= 50
      ? "error"
      : n >= 40
        ? "warn"
        : n >= 30
          ? "info"
          : "debug";

type Fields = Record<string, unknown>;
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Fields) : {});
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

function parseJson(text: string) {
  try {
    const o = JSON.parse(text);
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Fields) : null;
  } catch {
    return null;
  }
}

/** pino epoch ms, zap epoch s, or ISO string. */
function jsonTime(v: unknown, zone: number, now: number) {
  const n = typeof v === "number" ? (v > 1e12 ? v : v > 1e9 ? v * 1000 : NaN) : NaN;
  if (!Number.isNaN(n)) return n > now + 60_000 ? now : n;
  if (typeof v === "string" && /^\d{4}-\d\d-\d\d/.test(v)) return toEpoch(v, zone, now);
}

/** Method, URL (query masked), status, message, error. `lit`: status token index. */
function fromJson(o: Fields) {
  const req = obj(o.req ?? o.request);
  const res = obj(o.res ?? o.response);
  const status = str(res.statusCode ?? o.statusCode ?? o.status);
  const head = [str(req.method ?? o.method), str(req.url ?? o.url).replace(/\?.*/, "?<*>")]
    .join(" ")
    .trim();
  const msg = str(o.msg ?? o.message);
  const e = obj(o.err ?? o.error);
  const err =
    str(o.err) ||
    str(o.error) ||
    [str(e.type ?? e.name), str(e.message)].filter(Boolean).join(": ");
  const ok = /^[1-5]\d\d$/.test(status);
  const text = [head, ok && status, msg, err !== msg && err]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return { text, lit: ok ? (head ? head.split(" ").length : 0) : -1 };
}

function textLevel(text: string) {
  let level: Level = text.startsWith("tail: ") ? "error" : "info";
  const found = LEVEL.exec(text.slice(0, 64));
  if (found) {
    level = wordLevel(found[2]!);
    if (found.index <= 1)
      text = text.slice(found.index + found[0].length).replace(/^[\]):\s]+/, "");
  }
  return { level, text };
}

/** `at`: docker's stamp, wins over the line's own. */
function parseBody(body: string, zone: number, now: number, at?: number) {
  let text = body;
  const stamp = STAMPS.map((r) => body.match(r)).find(Boolean);
  const clf = stamp ? null : body.match(CLF);
  if (stamp) {
    at ??= toEpoch(stamp[1]!, zone, now);
    text = body.slice(stamp[0].length);
  } else if (clf) {
    at ??= toEpoch(`${clf[3]}-${month(clf[2]!)}-${clf[1]}T${clf[4]}${clf[5]}`, zone, now);
    // Access log: status is the level; words in the URL aren't.
    const status = +(body.match(/" (\d{3}) /)?.[1] ?? 0);
    const level: Level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
    return { at, level, text: body.trim(), lit: -1 };
  }
  const o = text[0] === "{" ? parseJson(text) : null;
  if (o) {
    const v = o.level ?? o.lvl ?? o.severity ?? o["log.level"];
    const s = str(v);
    const level = /^\d+$/.test(s) ? numLevel(+s) : s ? wordLevel(s) : undefined;
    at ??= jsonTime(o.time ?? o.ts ?? o.timestamp ?? o["@timestamp"], zone, now);
    const j = fromJson(o);
    if (j.text) return { at: at ?? now, level: level ?? textLevel(j.text).level, ...j };
    if (level) return { at: at ?? now, level, text: text.trim(), lit: -1 };
  }
  const found = textLevel(text);
  return { at: at ?? now, level: found.level, text: found.text.trim() || body.trim(), lit: -1 };
}

export function parseLine(line: string, zone: number, now: number) {
  const { source, stamp, body } = split(line);
  return { ...parseBody(body, zone, now, stamp ? toEpoch(stamp, 0, now) : undefined), source };
}

export const mask = (text: string) => MASKS.reduce((s, [r, to]) => s.replace(r, to), text);

export const tokens = (text: string) => text.split(/\s+/);

/** similarity 1: exact masked lines only; lower merges same-length lines differing in at most
 *  (1 - similarity) of their tokens, wildcards included, so templates can't drift loose. */
export function logBook(similarity = 0.7) {
  let groups: Group[] = [];
  let keys = new Map<string, Group>();
  const lines: Entry[] = [];
  const last = new Map<string, Entry>();
  let zone = 0;
  let zoned = false;
  let opened = 0;
  let total = 0;
  let next = 0;

  function place(e: Omit<Entry, "group" | "raw" | "more">) {
    const { level, text, at, seen, lit, source } = e;
    const t = tokens(mask(text));
    if (lit >= 0 && lit < t.length) t[lit] = tokens(text)[lit]!;
    const key = `${level} ${t.join(" ")}`;
    let g = keys.get(key);
    if (!g && similarity < 1 && t.length >= 4) {
      const allowed = Math.floor(t.length * (1 - similarity));
      g = groups.find(
        (c) =>
          c.level === level &&
          c.lit === lit &&
          (lit < 0 || c.tokens[lit] === t[lit]) &&
          c.tokens.length === t.length &&
          c.tokens.filter((x, i) => x === "<*>" || x !== t[i]).length <= allowed,
      );
      if (g) g.tokens = g.tokens.map((x, i) => (x === t[i] ? x : "<*>"));
    }
    if (!g && groups.length >= MAX_GROUPS) g = keys.get(`${level} <*>`);
    if (!g) {
      g = {
        id: next++,
        level,
        tokens: groups.length >= MAX_GROUPS ? ["<*>"] : t,
        count: 0,
        first: at,
        last: at,
        minutes: new Map(),
        fresh: seen - opened > WARMUP,
        trace: 0,
        newCount: 0,
        lit: groups.length >= MAX_GROUPS ? -1 : lit,
        sources: new Map(),
        services: new Map(),
      };
      groups.push(g);
      keys.set(`${level} ${g.tokens.join(" ")}`, g);
    }
    if (keys.size > 50_000)
      keys = new Map(groups.map((c) => [`${c.level} ${c.tokens.join(" ")}`, c]));
    keys.set(key, g);
    g.count++;
    if (seen - opened > WARMUP) g.newCount++;
    if (source) {
      const s = g.sources.size < MAX_SOURCES || g.sources.has(source) ? source : "other";
      g.sources.set(s, (g.sources.get(s) ?? 0) + 1);
      const v = service(source);
      const k = g.services.size < MAX_SOURCES || g.services.has(v) ? v : "other";
      g.services.set(k, (g.services.get(k) ?? 0) + 1);
    }
    g.first = Math.min(g.first, at);
    g.last = Math.max(g.last, at);
    const m = Math.floor(at / 60_000);
    g.minutes.set(m, (g.minutes.get(m) ?? 0) + 1);
    return g;
  }

  function push(raw: string, now = Date.now()) {
    const line = raw.replace(ANSI, "").trimEnd();
    if (!line.trim()) return;
    opened ||= now;
    // Server's `date +%z`; shell startup noise may come first.
    const z = !zoned && total < 20 && line.match(/^([+-])(\d\d)(\d\d)$/);
    if (z) {
      zoned = true;
      zone = (z[1] === "-" ? -1 : 1) * (+z[2]! * 60 + +z[3]!);
      return;
    }
    const { source, stamp, body } = split(line);
    if (!body.trim()) return;
    // Compose interleaves services: frame belongs to its own service's last record.
    const prev = last.get(source);
    const goDump = (e: Entry) =>
      /^(panic|fatal error):/.test(e.text) || e.more.some((l) => l.startsWith("goroutine "));
    if (prev && (MORE.test(body) || (GO_FRAME.test(body) && goDump(prev)))) {
      prev.more.push(body);
      prev.group.trace = Math.max(prev.group.trace, prev.more.length);
      return;
    }
    const p = parseBody(body, zone, now, stamp ? toEpoch(stamp, 0, now) : undefined);
    total++;
    const e = { ...p, raw: line, seen: now, more: [] as string[], source };
    const entry = { ...e, group: place(e) };
    lines.push(entry);
    if (last.size > 1000) last.clear();
    last.set(source, entry);
    if (lines.length > MAX_LINES * 1.2) lines.splice(0, lines.length - MAX_LINES);
  }

  /** New strictness: refold kept lines; counts then cover those only. */
  function regroup(to: number) {
    similarity = to;
    groups = [];
    keys = new Map();
    total = lines.length;
    for (const e of lines) {
      e.group = place(e);
      e.group.trace = Math.max(e.group.trace, e.more.length);
    }
  }

  return {
    push,
    regroup,
    lines,
    get groups() {
      return groups;
    },
    get total() {
      return total;
    },
    get opened() {
      return opened;
    },
  };
}

/** Values behind each masked or merged token, most common first, from kept lines. `hide`
 *  sees the two tokens before too: `Bearer <token>` split apart, a bare token looks harmless. */
export function values(g: Group, mine: Entry[], hide = (s: string) => s) {
  const split = mine.map((e) => tokens(e.text));
  return g.tokens.flatMap((t, i) => {
    if (!t.includes("<")) return [];
    const seen = new Map<string, number>();
    for (const s of split) {
      if (s[i] === undefined) continue;
      const near = s.slice(Math.max(0, i - 2), i + 1).join(" ");
      const v = hide(near) === near ? s[i]! : "[redacted]";
      seen.set(v, (seen.get(v) ?? 0) + 1);
    }
    const top = [...seen].sort((a, b) => b[1] - a[1]).slice(0, 3);
    return [{ t, top, more: seen.size - top.length }];
  });
}

/** Lines at or after `since`, to the minute: buckets cover every line seen, not just kept. */
export const countSince = (g: Group, since: number) =>
  [...g.minutes].reduce((n, [m, c]) => n + (m >= Math.floor(since / 60_000) ? c : 0), 0);

/** Last 30 minutes, oldest first. */
export function spark(g: Group, now: number) {
  const m = Math.floor(now / 60_000);
  return Array.from({ length: 30 }, (_, i) => g.minutes.get(m - 29 + i) ?? 0);
}
