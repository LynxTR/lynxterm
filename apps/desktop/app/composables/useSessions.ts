import { invoke } from "@tauri-apps/api/core";
import type { Terminal } from "@xterm/xterm";
import type { SessionState, SshTarget } from "~/components/SshTerminal.vue";

type Pane = {
  key: number;
  target: SshTarget;
  state: SessionState;
  session?: number;
  term?: Terminal;
  /** AI apps may read it. Memory only: ends with restart and lock. */
  shared?: boolean;
  readAt?: number;
  /** Command an AI app showed, waiting for Run, Edit or Dismiss. */
  proposal?: { command: string; reason: string; risks: string[]; blind: boolean };
};
/** Terminals, or one database and no panes. */
export type Tab = { key: number; panes: Pane[]; db?: DbTab };

const tabs = ref<Tab[]>([]);
const current = ref<number | null>(null);
const focusedPane = ref<number | null>(null);
let nextKey = 0;
/** Tab being dragged; merge: over terminal area, drop joins visible tab. */
const tabDrag = ref<{ key: number; merge: boolean } | null>(null);

const activeTab = computed(() => tabs.value.find((t) => t.key === current.value));
const activePane = computed(
  () =>
    activeTab.value?.panes.find((p) => p.key === focusedPane.value) ?? activeTab.value?.panes[0],
);
const panes = computed(() => tabs.value.flatMap((t) => t.panes));
const sessionFor = (h: { user: string; host: string; port: number }) =>
  panes.value.find((p) => p.session !== undefined && hostKey(p.target) === hostKey(h))?.session;

const pane = (target: SshTarget): Pane => ({
  key: nextKey++,
  target: { ...target },
  state: "connecting",
});

function start(target: SshTarget) {
  const tab = { key: nextKey++, panes: [pane(target)] };
  tabs.value.push(tab);
  current.value = tab.key;
  focusedPane.value = tab.panes[0]!.key;
}

/** Same database already open: that tab. */
async function openDatabase(
  d: Database,
  { table = "", sql = "", historyOpen = false }: Partial<DbTab> = {},
) {
  const { connect, browse, setSql } = useDatabases();
  let tab = tabs.value.find((t) => t.db && t.db.saved.id === d.id);
  if (!tab) {
    const hostPassword = await hostPasswordFor(d);
    if (hostPassword === null) return;
    const key = nextKey++;
    tabs.value.push({
      key,
      panes: [],
      db: {
        saved: { ...d },
        hostPassword,
        state: "connecting",
        error: "",
        view: "query",
        table: "",
        sql: "",
        ran: "",
        running: false,
        failed: "",
        historyOpen: false,
      },
    });
    tab = tabs.value.at(-1)!;
    current.value = key;
    // Before the wait: closed or left meanwhile, no pulling back.
    await connect(tab.db!);
  } else current.value = tab.key;
  const db = tab.db!;
  if (sql) {
    db.view = "query";
    setSql(db, sql);
  }
  if (historyOpen) Object.assign(db, { view: "query", historyOpen });
  if (table) await browse(db, table);
}

function closeTab(key: number) {
  const db = tabs.value.find((t) => t.key === key)?.db;
  if (db) {
    db.gone = true;
    useDatabases().release(db);
  }
  tabs.value = tabs.value.filter((t) => t.key !== key);
  if (current.value === key) current.value = tabs.value.at(-1)?.key ?? null;
}

function closePane(tab: Tab, key: number) {
  tab.panes = tab.panes.filter((p) => p.key !== key);
  if (!tab.panes.length) closeTab(tab.key);
}

function split() {
  const tab = activeTab.value;
  if (!tab || !activePane.value) return;
  const next = pane(activePane.value.target);
  tab.panes.push(next);
  focusedPane.value = next.key;
}

function moveTab(key: number, to: number) {
  const from = tabs.value.findIndex((t) => t.key === key);
  if (from < 0 || from === to) return;
  tabs.value.splice(to, 0, ...tabs.value.splice(from, 1));
}

/** Tab's panes join another tab as splits. */
function mergeTab(key: number, into: number) {
  const src = tabs.value.find((t) => t.key === key);
  const dst = tabs.value.find((t) => t.key === into);
  if (!src?.panes.length || !dst?.panes.length || src === dst) return;
  dst.panes.push(...src.panes);
  tabs.value = tabs.value.filter((t) => t !== src);
}

/** Pane leaves split for its own tab, right after old one. */
function detachPane(tab: Tab, key: number) {
  const p = tab.panes.find((x) => x.key === key);
  if (!p || tab.panes.length < 2) return;
  tab.panes = tab.panes.filter((x) => x !== p);
  const own = { key: nextKey++, panes: [p] };
  tabs.value.splice(tabs.value.indexOf(tab) + 1, 0, own);
  current.value = own.key;
  focusedPane.value = p.key;
}

const connect = (h: SavedHost) => start({ ...h, password: "" });
function runOn(h: SavedHost, command: string, what: string) {
  start({ ...h, name: `${hostName(h)}: ${what}`, password: "", command });
  return tabs.value.at(-1)!.panes[0]!;
}

type Panel = "sftp" | "monitor" | "snippets" | "forwards";
const panel = ref<Panel | null>(null);
function openFiles(h: SavedHost) {
  connect(h);
  panel.value = "sftp";
}

function runSnippet(s: { name: string; command: string }) {
  const pane = activePane.value;
  if (pane?.session === undefined) return;
  invoke("ssh_write", { id: pane.session, data: `${s.command}\r` });
  logActivity(pane.target, { kind: "snippet", title: `Ran snippet ${s.name}`, detail: s.command });
}

export const useSessions = () => ({
  tabs,
  panes,
  runOn,
  current,
  focusedPane,
  activePane,
  sessionFor,
  connect,
  openDatabase,
  openFiles,
  panel,
  runSnippet,
  closeTab,
  closePane,
  split,
  moveTab,
  mergeTab,
  detachPane,
  tabDrag,
});
