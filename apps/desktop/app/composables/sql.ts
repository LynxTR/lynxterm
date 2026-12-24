import { SH_COLORS, escapeHtml } from "./serviceFile";

export type Engine = "postgres" | "cockroach" | "mysql" | "mariadb" | "sqlite" | "clickhouse";
type Cell = string | null;
export type Rows = {
  columns: string[];
  rows: Cell[][];
  affected: number | null;
  capped: boolean;
  ms: number;
};

export type Column = {
  name: string;
  type: string;
  nullable: boolean;
  fallback: Cell;
  key: boolean;
  /** Foreign key: table id and column it points to. */
  to?: { table: string; column: string };
};
export type Table = {
  /** `schema.table` */
  id: string;
  schema: string;
  name: string;
  view: boolean;
  rows: number | null;
  columns: Column[];
  indexes: { name: string; definition: string }[];
};
export type Schema = { version: string; current: string; tables: Table[] };
/** db_schema's reply. Cell order: `Schema` in db.rs. */
export type Catalog = {
  version: string;
  current: string;
  tables: Cell[][];
  columns: Cell[][];
  links: Cell[][];
  indexes: Cell[][];
};

export function buildSchema(c: Catalog): Schema {
  const tables = new Map<string, Table>();
  for (const [schema, name, kind, rows] of c.tables)
    tables.set(`${schema}.${name}`, {
      id: `${schema}.${name}`,
      schema: schema!,
      name: name!,
      view: kind === "v",
      rows: rows === null || kind === "v" ? null : Number(rows),
      columns: [],
      indexes: [],
    });
  for (const [schema, table, name, type, nullable, fallback, key] of c.columns)
    tables.get(`${schema}.${table}`)?.columns.push({
      name: name!,
      type: type ?? "",
      nullable: nullable === "y",
      fallback: fallback ?? null,
      key: key === "y",
    });
  for (const [schema, table, column, toSchema, toTable, toColumn] of c.links) {
    const from = tables.get(`${schema}.${table}`)?.columns.find((x) => x.name === column);
    if (from) from.to = { table: `${toSchema}.${toTable}`, column: toColumn ?? "" };
  }
  for (const [schema, table, name, definition] of c.indexes)
    tables.get(`${schema}.${table}`)?.indexes.push({
      name: name!,
      // CREATE [UNIQUE] INDEX x ON t USING btree (id): only what differs.
      definition: (definition ?? "")
        .replace(/^CREATE (UNIQUE )?(?:INVERTED )?INDEX .*? USING (\w+) /i, (_, u, how) =>
          [u && "unique", how !== "btree" && how].filter(Boolean).join(" ").concat(" "),
        )
        .trim(),
    });
  return { version: shortVersion(c.version), current: c.current, tables: [...tables.values()] };
}

/** "PostgreSQL 18.4 on x86_64...": v18.4 */
export const shortVersion = (v: string) => `v${v.match(/\d+(\.\d+)+/)?.[0] ?? v}`;

const KEYWORDS =
  "select|from|where|and|or|not|in|is|null|like|ilike|between|exists|as|on|using|join|left|right|full|inner|outer|cross|lateral|group|order|by|having|limit|offset|fetch|union|intersect|except|all|any|distinct|asc|desc|nulls|first|last|case|when|then|else|end|with|recursive|insert|into|values|update|set|delete|returning|create|alter|drop|truncate|table|view|index|unique|primary|foreign|references|key|constraint|default|check|cascade|column|add|begin|commit|rollback|explain|analyze|show|describe|use|pragma|grant|revoke|to|if|true|false|interval|over|partition|window|filter|for|user|do|conflict|database|schema";
// String, comment, quoted name. Unclosed runs to the end: half-typed text.
const STRING = String.raw`'(?:[^']|'')*(?:'|$)|\$(?<tag>\w*)\$[^]*?(?:\$\k<tag>\$|$)`;
const COMMENT = String.raw`--.*|\/\*[^]*?(?:\*\/|$)`;
const NAME = String.raw`"(?:[^"]|"")*(?:"|$)|${"`"}[^${"`"}]*(?:${"`"}|$)`;
const TOKEN = new RegExp(
  String.raw`(?<comment>${COMMENT})|(?<string>${STRING})|(?<name>${NAME})|\b(?<keyword>${KEYWORDS})\b|\b(?<fn>[a-z_]\w*)(?=\s*\()|\b(?<number>\d+(?:\.\d+)?)\b|(?<operator>[=<>!*+\-/|%~]+)`,
  "gi",
);
const COLORS = ["comment", "string", "name", "keyword", "fn", "number", "operator"];

export function highlightSql(sql: string) {
  let html = "";
  let last = 0;
  for (const m of sql.matchAll(TOKEN)) {
    const color = SH_COLORS[COLORS.findIndex((c) => m.groups![c] !== undefined)];
    html += `${escapeHtml(sql.slice(last, m.index))}<span class="${color}">${escapeHtml(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return html + escapeHtml(sql.slice(last));
}

/** One clause per line. Only spaces change; strings, comments and parentheses stay as typed.
 *  ponytail: no nested indenting, a real formatter if long subqueries need it. */
export function formatSql(sql: string) {
  // MySQL's \' and # comment read differently per engine: leave alone.
  if (/\\'|#/.test(sql)) return sql;
  const kept: string[] = [];
  const keep = (s: string) => `\0${kept.push(s) - 1}\0`;
  let text = sql
    .replace(new RegExp(`(?:${COMMENT})\\n?|${STRING}|${NAME}`, "g"), (s) =>
      keep(s.startsWith("--") ? `${s.trimEnd()}\n` : s),
    )
    .replace(/\s+/g, " ");
  // Innermost first.
  for (let n = -1; n !== kept.length;) {
    n = kept.length;
    text = text.replace(/\([^()]*\)/g, keep);
  }
  text = text
    .replace(
      / ?\b((?:(?:left|right|full|inner|cross) (?:outer )?)?join|(?<!(?:delete|distinct) )from|where|group by|order by|having|limit|union|returning|values|set|select)\b/gi,
      "\n$1",
    )
    .replace(/; ?/g, ";\n");
  while (text.includes("\0")) text = text.replace(/\0(\d+)\0/g, (_, i) => kept[i]!);
  return text.replace(/\n[ \n]*/g, "\n").trim();
}

function quoteName(engine: Engine, name: string) {
  const q = ["mysql", "mariadb", "clickhouse"].includes(engine) ? "`" : '"';
  // ClickHouse reads backslashes inside quotes too.
  if (engine === "clickhouse") name = name.replaceAll("\\", "\\\\");
  return q + name.replaceAll(q, q + q) + q;
}

export const browseSql = (engine: Engine, t: Table, current: string) =>
  `select * from ${(t.schema === current ? [t.name] : [t.schema, t.name])
    .map((n) => quoteName(engine, n))
    .join(".")} limit 100`;

/** Changes data for good, and easy to run by accident. */
export function wipes(sql: string) {
  let text = sql.replace(new RegExp(`${COMMENT}|${STRING}|${NAME}`, "g"), " x ");
  // Parentheses on their own: a subquery's WHERE says nothing about the statement around it.
  const inner: string[] = [];
  for (let n = -1; n !== inner.length;) {
    n = inner.length;
    text = text.replace(/\(([^()]*)\)/g, (_, s) => (inner.push(s), " x "));
  }
  return [...text.split(";"), ...inner].some(
    (s) =>
      /\b(drop|truncate)\b/i.test(s) ||
      (/\b(delete\s+from|(?<!\b(do|for|on|key)\s+)update)\b/i.test(s) && !/\bwhere\b/i.test(s)),
  );
}

/** What schema knows of result columns, by name in the tables a query mentions. Servers' own
 *  answer differs per engine.
 *  ponytail: `count(*) as id` gets a key icon too; ask server if that ever misleads. */
export function describeColumns(sql: string, names: string[], schema?: Schema) {
  const mentioned = [...sql.matchAll(/\b(?:from|join|update|into)\s+([\w$."`]+)/gi)].map((m) =>
    m[1]!.replace(/["`]/g, "").toLowerCase(),
  );
  const tables = (schema?.tables ?? []).filter((t) =>
    mentioned.some((m) => m === t.name.toLowerCase() || m === t.id.toLowerCase()),
  );
  return names.map((name) => tables.flatMap((t) => t.columns).find((c) => c.name === name));
}

export const toCsv = ({ columns, rows }: Pick<Rows, "columns" | "rows">) =>
  [columns, ...rows]
    .map((r) =>
      r.map((v) => (/[",\r\n]/.test(v ?? "") ? `"${v!.replaceAll('"', '""')}"` : (v ?? ""))).join(),
    )
    .join("\n");

/** Values stay text: INT8 as a JSON number would lose digits. */
export function toJson({ columns, rows }: Pick<Rows, "columns" | "rows">) {
  // Two columns named id: id, id_2. Neither lost.
  const names = columns.map((c, i) => {
    const n = columns.slice(0, i).filter((x) => x === c).length;
    return n ? `${c}_${n + 1}` : c;
  });
  return JSON.stringify(
    rows.map((r) => Object.fromEntries(r.map((v, i) => [names[i], v]))),
    null,
    2,
  );
}

export const shortCount = (n: number) =>
  Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })
    .format(n)
    .toLowerCase();
