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
}

const MAX_LINES = 5000;
// ponytail: flat cap with an "other" bucket; LRU eviction if long sessions need it.
const MAX_GROUPS = 1000;
const WARMUP = 5000;

const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const MORE = /^(\s|Caused by:|\}|\.\.\. \d+ more)/;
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

export function parseLine(line: string, zone: number, now: number) {
  let text = line;
  let at = now;
  const stamp = STAMPS.map((r) => line.match(r)).find(Boolean);
  const clf = stamp ? null : line.match(CLF);
  if (stamp) {
    at = toEpoch(stamp[1]!, zone, now);
    text = line.slice(stamp[0].length);
  } else if (clf) {
    at = toEpoch(`${clf[3]}-${month(clf[2]!)}-${clf[1]}T${clf[4]}${clf[5]}`, zone, now);
    // Access log: status is the level; words in the URL aren't.
    const status = +(line.match(/" (\d{3}) /)?.[1] ?? 0);
    const level: Level = status >= 500 ? "error" : status >= 400 ? "warn" : "info";
    return { at, level, text: line.trim() };
  }
  let level: Level = line.startsWith("tail: ") ? "error" : "info";
  const found = LEVEL.exec(text.slice(0, 64));
  if (found) {
    const w = found[2]!.toLowerCase();
    level = /^(f|p|c|em|a|er)/.test(w)
      ? "error"
      : w[0] === "w"
        ? "warn"
        : /^(d|t)/.test(w)
          ? "debug"
          : "info";
    if (found.index <= 1)
      text = text.slice(found.index + found[0].length).replace(/^[\]):\s]+/, "");
  }
  return { at, level, text: text.trim() || line.trim() };
}

export const mask = (text: string) => MASKS.reduce((s, [r, to]) => s.replace(r, to), text);

export const tokens = (text: string) => text.split(/\s+/);

/** similarity 1: exact masked lines only; lower merges same-length lines differing in at most
 *  (1 - similarity) of their tokens, wildcards included, so templates can't drift loose. */
export function logBook(similarity = 0.7) {
  let groups: Group[] = [];
  let keys = new Map<string, Group>();
  const lines: Entry[] = [];
  let zone = 0;
  let zoned = false;
  let opened = 0;
  let total = 0;
  let next = 0;

  function place(level: Level, text: string, at: number, seen: number) {
    const t = tokens(mask(text));
    const key = `${level} ${t.join(" ")}`;
    let g = keys.get(key);
    if (!g && similarity < 1 && t.length >= 4) {
      const allowed = Math.floor(t.length * (1 - similarity));
      g = groups.find(
        (c) =>
          c.level === level &&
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
      };
      groups.push(g);
      keys.set(`${level} ${g.tokens.join(" ")}`, g);
    }
    if (keys.size > 50_000)
      keys = new Map(groups.map((c) => [`${c.level} ${c.tokens.join(" ")}`, c]));
    keys.set(key, g);
    g.count++;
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
    const prev = lines.at(-1);
    if (prev && MORE.test(line)) {
      prev.more.push(line);
      prev.group.trace = Math.max(prev.group.trace, prev.more.length);
      return;
    }
    const { at, level, text } = parseLine(line, zone, now);
    total++;
    const group = place(level, text, at, now);
    lines.push({ raw: line, at, seen: now, level, text, more: [], group });
    if (lines.length > MAX_LINES * 1.2) lines.splice(0, lines.length - MAX_LINES);
  }

  /** New strictness: refold kept lines; counts then cover those only. */
  function regroup(to: number) {
    similarity = to;
    groups = [];
    keys = new Map();
    total = lines.length;
    for (const e of lines) {
      e.group = place(e.level, e.text, e.at, e.seen);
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
  };
}

/** Last 30 minutes, oldest first. */
export function spark(g: Group, now: number) {
  const m = Math.floor(now / 60_000);
  return Array.from({ length: 30 }, (_, i) => g.minutes.get(m - 29 + i) ?? 0);
}
