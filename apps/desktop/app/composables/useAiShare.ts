import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { SshTarget } from "~/components/SshTerminal.vue";
import type { Level, logBook } from "~/composables/logBook";

type Args = { id?: unknown; lines?: unknown; level?: unknown; patterns?: unknown; topic?: unknown };
type Ask = { id: number; tool: string; args?: Args | null };
type Reply = { text: string; error?: boolean };

const running = ref(false);
const failed = ref("");

/** Log open on Logs page that user shared; one at a time, ends when another opens. */
type SharedLog = {
  id: string;
  file: string;
  host: string;
  book: () => ReturnType<typeof logBook>;
  state: () => string;
};
const sharedLog = shallowRef<SharedLog | null>(null);
const logReadAt = ref(0);

const count = (v: unknown, fallback: number, max: number) =>
  Math.min(Math.max(Math.trunc(Number(v) || fallback), 1), max);

const sharedPanes = () => useSessions().panes.value.filter((p) => p.shared && p.term);

const STATUS: Record<Health, string> = {
  ok: "ok",
  warn: "warning",
  crit: "critical",
  unknown: "unknown",
  missing: "not installed",
};

/** Host card buttons, simplified: AI points user at them. */
function buttons(s: Service, r: { health: Health; update: string }) {
  const has = (f: ServiceFunction) => s.functions[f] !== undefined;
  if (r.health === "missing") return has("install") ? ["Install"] : [];
  return [
    ...(r.health !== "ok" && has("fix") ? [s.fixLabel || "Fix"] : []),
    ...(r.update && has("upgrade") ? ["Upgrade"] : []),
  ];
}

function services(target: SshTarget): Reply {
  const h = savedHost(target);
  if (!h) return { text: "This terminal's host isn't saved in Lynxterm, so it has no services." };
  const results = healthOf(h.id!);
  const list = useServices().available.value.map((s) => {
    const r = results[s.id!];
    if (!r) return { name: s.name, status: "not checked yet" };
    return {
      name: s.name,
      ...(s.description && { description: s.description }),
      status: STATUS[r.health],
      ...(r.summary && r.health !== "missing" && { result: hideSecrets(r.summary) }),
      ...(r.version && { version: hideSecrets(r.version) }),
      ...(r.update && { updateAvailable: hideSecrets(r.update) }),
      ...((r.health === "warn" || r.health === "crit") && s.why && { why: s.why }),
      checkedMinutesAgo: Math.round((Date.now() - r.at) / 60_000),
      buttons: buttons(s, r),
    };
  });
  // Hidden per field: a key block with no end line would eat the rest of the JSON.
  return { text: JSON.stringify({ host: hostName(h), services: list }, null, 2) };
}

const LEVELS: Level[] = ["error", "warn", "info", "debug"];

function readLog(args?: Args | null): Reply {
  const log = sharedLog.value;
  if (!log)
    return {
      text: "No log is shared. The user can open one on Lynxterm's Logs page and press Share.",
    };
  logReadAt.value = Date.now();
  const book = log.book();
  const floor = LEVELS.indexOf(args?.level as Level);
  const keep = (l: Level) => floor < 0 || LEVELS.indexOf(l) <= floor;
  const now = Date.now();
  const patterns = book.groups
    .filter((g) => keep(g.level))
    .sort((a, b) => b.count - a.count)
    .slice(0, count(args?.patterns, 50, 300))
    .map((g) => ({
      level: g.level,
      count: g.count,
      pattern: hideSecrets(g.tokens.join(" ")),
      lastSeenMinutesAgo: Math.max(0, Math.round((now - g.last) / 60_000)),
      ...(g.fresh && { newSinceOpened: true }),
      ...(g.trace && { stackTraceLines: g.trace }),
    }));
  // One block: a key spread over lines is hidden whole.
  const n = count(args?.lines, 20, 500);
  const recent = book.lines
    .filter((e) => keep(e.level))
    .slice(-(n + MARGIN))
    .flatMap((e) => [e.raw, ...e.more])
    .join("\n");
  const out = {
    file: log.file,
    host: log.host,
    state: log.state(),
    linesSeen: book.total,
    patterns,
    recentLines: hiddenTail(recent, n),
  };
  return { text: JSON.stringify(out, null, 2) };
}

function answer({ tool, args }: Ask): Reply {
  if (tool === "read_log") return readLog(args);
  if (tool === "guide") {
    const text = GUIDES[String(args?.topic)];
    return text
      ? { text }
      : {
          text: `No guide for ${args?.topic}. Topics: ${Object.keys(GUIDES).join(", ")}`,
          error: true,
        };
  }
  const shared = sharedPanes();
  if (tool === "list_terminals") {
    if (!shared.length)
      return {
        text: "No terminal is shared. The user can share one with the Share button in the terminal tools on the right of Lynxterm.",
      };
    const list = shared.map((p) => ({
      id: p.key,
      host: hostName(p.target),
      connected: p.state === "open",
      fullScreenApp: p.term!.buffer.active.type === "alternate",
    }));
    return { text: JSON.stringify(list, null, 2) };
  }
  const pane = shared.find((p) => p.key === args?.id);
  if (!pane)
    return { text: `No shared terminal with id ${args?.id}. Call list_terminals.`, error: true };
  pane.readAt = Date.now();
  if (tool === "list_services") return services(pane.target);
  const n = count(args?.lines, 100, 1000);
  return { text: hiddenTail(screenText(pane.term!.buffer.active, n + MARGIN), n) };
}

// One at a time: quick on, off must not leave a start finishing after the stop.
let applying = Promise.resolve();
const apply = (on: boolean) => (applying = applying.then(() => applyNow(on)));
async function applyNow(on: boolean) {
  failed.value = "";
  if (!on) {
    // Not sharedPanes(): pane shared before its terminal mounted too.
    useSessions().panes.value.forEach((p) => (p.shared = false));
    sharedLog.value = null;
  }
  try {
    await invoke(on ? "mcp_start" : "mcp_stop");
    running.value = on;
  } catch (e) {
    running.value = false;
    failed.value = String(e);
  }
}

let started = false;
/** Once per unlock: lock reloads page, which also ends all sharing. */
export function startAiShare() {
  if (started) return;
  started = true;
  listen<Ask>("mcp-ask", ({ payload }) => {
    let reply: Reply;
    try {
      reply = answer(payload);
    } catch (e) {
      reply = { text: `Lynxterm couldn't answer: ${e}`, error: true };
    }
    invoke("mcp_reply", { id: payload.id, reply });
  });
  const settings = useSettings();
  watch(() => settings.aiShare, apply, { immediate: true });
}

export const useAiShare = () => ({
  running,
  failed,
  sharedLog,
  logReadAt,
  retry: () => apply(useSettings().aiShare),
});
