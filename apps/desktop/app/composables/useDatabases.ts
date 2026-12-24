import { invoke } from "@tauri-apps/api/core";

export interface Database {
  id?: string;
  name: string;
  engine: Engine;
  /** Empty: straight from this machine. */
  hostId: string;
  address: string;
  port: number;
  /** SQLite: path of the file. */
  database: string;
  user: string;
  password?: string;
  /** Password in vault; value never comes here. */
  hasPassword?: boolean;
  writes: boolean;
  tls: boolean;
  cert: string;
  /** Table ids. */
  pinned: string[];
}

// Icon names written in full so Nuxt Icon bundles them.
export const ENGINES: Record<
  Engine,
  { label: string; icon: string; bg: string; dark?: boolean; port: number; tlsPort?: number }
> = {
  postgres: {
    label: "PostgreSQL",
    icon: "i-simple-icons-postgresql",
    bg: "#336791",
    port: 5432,
  },
  cockroach: {
    label: "CockroachDB",
    icon: "i-simple-icons-cockroachlabs",
    bg: "#6933ff",
    port: 26257,
  },
  mysql: { label: "MySQL", icon: "i-simple-icons-mysql", bg: "#4479a1", port: 3306 },
  mariadb: { label: "MariaDB", icon: "i-simple-icons-mariadb", bg: "#1f6e8c", port: 3306 },
  sqlite: { label: "SQLite", icon: "i-simple-icons-sqlite", bg: "#0f80cc", port: 0 },
  clickhouse: {
    label: "ClickHouse",
    icon: "i-simple-icons-clickhouse",
    bg: "#ffcc01",
    dark: true,
    port: 8123,
    tlsPort: 8443,
  },
};

/** Database behind an open tab. */
export type DbTab = {
  saved: Database;
  /** For Reconnect. Memory only. */
  hostPassword: string;
  state: "connecting" | "open" | "closed";
  /** Tab closed while still connecting. */
  gone?: boolean;
  session?: number;
  error: string;
  schema?: Schema;
  view: "query" | "map" | "columns";
  /** Picked table's id. */
  table: string;
  sql: string;
  /** What `result` or `failed` is about. */
  ran: string;
  running: boolean;
  result?: Rows;
  failed: string;
  historyOpen: boolean;
  /** AI apps may read the result. Memory only: ends with restart and lock. */
  shared?: boolean;
  readAt?: number;
};

const databases = ref<Database[]>([]);

export const databaseName = (d: Database) =>
  d.name || baseName(d.database) || d.address || ENGINES[d.engine]?.label || d.engine;

/** `app_reader@app_db`, or the file. */
export const databaseLabel = (d: Database) =>
  d.engine === "sqlite" ? d.database : [d.user, d.database].filter(Boolean).join("@");

const { refresh, save, remove } = vaultList(databases, "database", databaseName);

/** Unknown certificate: asks, then fingerprint stays on `d` for caller to save. */
export async function openSession(d: Database, hostPassword: string): Promise<number> {
  try {
    return await invoke<number>("db_open", { database: d, hostPassword });
  } catch (e) {
    const [, print, why] = String(e).match(/^unknown-cert:(\w+):([^]*)/) ?? [];
    if (!print) throw e;
    const ok = await askConfirm({
      title: d.cert ? "The certificate changed" : "Trust this certificate?",
      description: d.cert
        ? `${databaseName(d)} shows another certificate than the one you trusted. Fine if it was renewed. If not, someone may be in between.`
        : `This machine can't check it: ${why}. Usual for a database with its own certificates. Trust it if the fingerprint is the server's.`,
      // As openssl prints it. Space: room to wrap.
      detail: `SHA-256 ${print
        .toUpperCase()
        .replace(/..(?=.)/g, "$&:")
        .replace(/.{48}/, "$& ")}`,
      label: "Trust it",
    });
    if (!ok) throw "The server's certificate isn't trusted.";
    d.cert = print;
    return openSession(d, hostPassword);
  }
}

/** null: dialog closed. */
export async function hostPasswordFor(d: Database) {
  const h = hostById(d.hostId);
  return h && asksPassword(h) ? askPassword(`Password for ${hostLabel(h)}`) : "";
}

async function connect(db: DbTab) {
  db.state = "connecting";
  db.error = "";
  // Edited since: reconnect uses new values.
  const saved = databases.value.find((d) => d.id === db.saved.id);
  if (saved) db.saved = { ...saved };
  try {
    const session = await openSession(db.saved, db.hostPassword);
    if (db.gone) return void invoke("db_close", { id: session });
    db.session = session;
    if (saved && saved.cert !== db.saved.cert) await save(db.saved);
    await loadSchema(db);
    db.state = "open";
    db.failed = "";
  } catch (e) {
    db.state = "closed";
    db.error = String(e);
    release(db);
  }
}

async function loadSchema(db: DbTab) {
  const catalog = await invoke<Catalog>("db_schema", { id: db.session });
  // Raw: thousands of columns, never edited.
  db.schema = markRaw(buildSchema(catalog));
}

function release(db: DbTab) {
  if (db.session !== undefined) invoke("db_close", { id: db.session });
  db.session = undefined;
}

async function run(db: DbTab, sql = db.sql) {
  if (db.running || db.session === undefined || !sql.trim()) return;
  if (db.saved.writes && wipes(sql)) {
    const ok = await askConfirm({
      title: `Run this on ${databaseName(db.saved)}?`,
      description: "It drops data, or changes every row. There is no undo.",
      detail: sql.length > 400 ? `${sql.slice(0, 400)}...` : sql,
      label: "Run",
    });
    if (!ok) return;
  }
  db.running = true;
  try {
    db.result = markRaw(await invoke<Rows>("db_query", { id: db.session, sql }));
    db.failed = "";
    db.ran = sql;
  } catch (e) {
    const why = String(e);
    // Prefix from db.rs. Last rows stay.
    if (why.startsWith("Connection lost.")) {
      db.state = "closed";
      db.error = why;
      release(db);
    } else {
      db.result = undefined;
      db.failed = why;
      db.ran = sql;
    }
  } finally {
    db.running = false;
    // Deleted meanwhile: its history is gone, stays gone.
    if (databases.value.some((d) => d.id === db.saved.id))
      useHistory().recordQuery(db.saved.id!, sql);
  }
}

/** Editor text replaced; typed text not run yet can come back. */
function setSql(db: DbTab, sql: string) {
  const typed = db.sql;
  db.sql = sql;
  if (typed.trim() && typed !== db.ran && typed !== sql)
    useToast().add({
      title: "Replaced what you typed",
      icon: "i-ph-arrow-counter-clockwise",
      actions: [{ label: "Bring it back", onClick: () => void (db.sql = typed) }],
    });
}

function browse(db: DbTab, id: string) {
  const table = db.schema?.tables.find((t) => t.id === id);
  if (!table) return;
  db.table = id;
  db.view = "query";
  setSql(db, browseSql(db.saved.engine, table, db.schema!.current));
  return run(db);
}

function togglePin(db: DbTab, id: string) {
  const pinned = db.saved.pinned.includes(id)
    ? db.saved.pinned.filter((x) => x !== id)
    : [...db.saved.pinned, id];
  db.saved.pinned = pinned;
  const saved = databases.value.find((d) => d.id === db.saved.id);
  return saved && save({ ...saved, pinned });
}

export const useDatabases = () => ({
  databases,
  refresh,
  save,
  remove: (id: string) => remove(id).then(() => useHistory().purge(`db:${id}`)),
  connect,
  loadSchema,
  release,
  run,
  setSql,
  browse,
  togglePin,
});
