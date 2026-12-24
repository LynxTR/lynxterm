import { invoke } from "@tauri-apps/api/core";
import type { Terminal } from "@xterm/xterm";
import { listen } from "@tauri-apps/api/event";
import type { SshTarget } from "~/components/SshTerminal.vue";
import {
  LEVELS,
  values,
  type Entry,
  type Group,
  type Level,
  type logBook,
} from "~/composables/logBook";

type Args = {
  id?: unknown;
  lines?: unknown;
  level?: unknown;
  patterns?: unknown;
  topic?: unknown;
  since?: unknown;
  match?: unknown;
  last?: unknown;
  command?: unknown;
  reason?: unknown;
  rows?: unknown;
};
type Ask = { id: number; tool: string; args?: Args | null };
type Reply = { text: string; error?: boolean };

const running = ref(false);
const failed = ref("");

/** Log open on Logs page that user shared; one at a time, ends when another opens. */
type SharedLog = {
  id: string;
  /** `file: /var/log/syslog`, `docker: docker compose -p shop logs api`. */
  source: string;
  host: string;
  book: () => ReturnType<typeof logBook>;
  state: () => string;
  /** Docker, swarm, journal: times Lynxterm started the command, reruns included. */
  runs?: () => number;
};
const sharedLog = shallowRef<SharedLog | null>(null);
const logReadAt = ref(0);

const count = (v: unknown, fallback: number, max: number) =>
  Math.min(Math.max(Math.trunc(Number(v) || fallback), 1), max);

const sharedPanes = () => useSessions().panes.value.filter((p) => p.shared && p.term);
type Pane = ReturnType<typeof sharedPanes>[number];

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
  const all = useServices().available.value;
  // Not installed: one name list, not an entry each.
  const missing = all.filter((s) => results[s.id!]?.health === "missing").map((s) => s.name);
  const list = all.flatMap((s) => {
    const r = results[s.id!];
    if (!r) return [{ name: s.name, status: "not checked yet" }];
    if (r.health === "missing") return [];
    return [
      {
        name: s.name,
        ...(s.description && { description: s.description }),
        status: STATUS[r.health],
        ...(r.summary && { result: hideSecrets(r.summary) }),
        ...(r.detail && { details: hideSecrets(r.detail) }),
        ...(r.version && { version: hideSecrets(r.version) }),
        ...(r.update && { updateAvailable: hideSecrets(r.update) }),
        ...((r.health === "warn" || r.health === "crit") && s.why && { why: s.why }),
        checkedMinutesAgo: Math.round((Date.now() - r.at) / 60_000),
        buttons: buttons(s, r),
      },
    ];
  });
  const m = liveOf(h)?.samples.at(-1);
  const usage = m && {
    sampledMinutesAgo: Math.round((Date.now() - m.t * 1000) / 60_000),
    cpuPercent: m.cpu,
    memoryUsedMb: m.memUsed,
    memoryTotalMb: m.memTotal,
    diskRootUsedPercent: m.disk,
    ...(m.load !== undefined && { load1: m.load, cores: m.cores }),
  };
  // Hidden per field: a key block with no end line would eat the rest of the JSON.
  return {
    text: JSON.stringify(
      {
        host: hostName(h),
        ...(usage && { usage }),
        services: list,
        ...(missing.length && { notInstalled: missing }),
      },
      null,
      2,
    ),
  };
}

const iso = (t: number) => new Date(t).toISOString();

function readLog(args?: Args | null): Reply {
  const log = sharedLog.value;
  if (!log)
    return {
      text: "No log is shared. The user can open one on Lynxterm's Logs page and press Share.",
    };
  const since = args?.since === undefined ? undefined : Date.parse(String(args.since));
  if (since !== undefined && Number.isNaN(since))
    return { text: "since: not a time. Use ISO 8601, like 2026-12-10T12:00:00Z.", error: true };
  logReadAt.value = Date.now();
  const book = log.book();
  const floor = LEVELS.indexOf(args?.level as Level);
  const keep = (l: Level) => floor < 0 || LEVELS.indexOf(l) <= floor;
  const q = String(args?.match ?? "").toLowerCase();
  const hit = (e: Entry) => !q || [e.raw, ...e.more].some((l) => l.toLowerCase().includes(q));
  const kept = new Map<Group, Entry[]>();
  for (const e of book.lines) {
    if (!kept.has(e.group)) kept.set(e.group, []);
    kept.get(e.group)!.push(e);
  }
  const inWindow = (g: Group) => (since === undefined ? g.count : countSince(g, since));
  const now = Date.now();
  const patterns = book.groups
    .filter((g) => keep(g.level))
    .map((g) => ({ g, n: inWindow(g) }))
    .filter(
      ({ g, n }) =>
        n > 0 && (!q || g.tokens.join(" ").toLowerCase().includes(q) || kept.get(g)?.some(hit)),
    )
    .sort((a, b) => b.n - a.n)
    .slice(0, count(args?.patterns, 50, 300))
    .map(({ g, n }) => {
      const vals = values(g, kept.get(g) ?? [], hideSecrets);
      return {
        level: g.level,
        count: n,
        ...(since === undefined && { countSinceOpened: g.newCount }),
        pattern: hideSecrets(g.tokens.join(" ")),
        firstSeen: iso(g.first),
        lastSeen: iso(g.last),
        lastSeenMinutesAgo: Math.max(0, Math.round((now - g.last) / 60_000)),
        ...(g.sources.size && { sources: Object.fromEntries(g.sources) }),
        ...(vals.length && {
          values: vals.map((v) => ({
            token: v.t,
            top: Object.fromEntries(v.top),
            ...(v.more && { otherValues: v.more }),
          })),
        }),
        ...(g.fresh && { newSinceOpened: true }),
        ...(g.trace && { stackTraceLines: g.trace }),
      };
    });
  // One block: a key spread over lines is hidden whole.
  const n = count(args?.lines, 20, 500);
  const recent = book.lines
    .filter((e) => keep(e.level) && (since === undefined || e.at >= since) && hit(e))
    .slice(-(n + MARGIN))
    .flatMap((e) => [e.raw, ...e.more])
    .join("\n");
  const times = book.groups.flatMap((g) => [g.first, g.last]);
  const last = book.lines.at(-1)?.seen;
  const out = {
    source: log.source,
    host: log.host,
    state: log.state(),
    ...(log.runs && { reruns: Math.max(0, log.runs() - 1) }),
    ...(last && { lastLineArrivedMinutesAgo: Math.round((now - last) / 60_000) }),
    openedAt: iso(book.opened || now),
    ...(times.length && { linesFrom: iso(Math.min(...times)), linesTo: iso(Math.max(...times)) }),
    linesSeen: book.total,
    linesKept: book.lines.length,
    ...(since !== undefined && { since: iso(since) }),
    ...(q && { match: q }),
    patterns,
    recentLines: hiddenTail(recent, n),
  };
  return { text: JSON.stringify(out, null, 2) };
}

function commands(term: Terminal, args?: Args | null): Reply {
  const list = commandsOf(term).slice(-count(args?.last, 10, 50));
  if (!list.length)
    return {
      text: "No commands seen yet. Lynxterm sees them only with its shell integration (bash or zsh, Terminal settings); use read_terminal.",
    };
  const b = term.buffer.active;
  const out = list.map((r) => ({
    command: hideSecrets(r.command),
    started: iso(r.start),
    ...(r.end ? { ended: iso(r.end) } : { running: true }),
    exitCode: r.exit,
    output:
      r.output ??
      clip(
        hideSecrets(
          rangeText(b, r.from?.isDisposed ? 0 : (r.from?.line ?? 0), b.baseY + b.cursorY + 1),
        ),
      ),
  }));
  return { text: JSON.stringify(out, null, 2) };
}

function propose(pane: Pane, args?: Args | null): Reply {
  const settings = useSettings();
  const refused = !settings.aiPropose
    ? "The user hasn't turned on command suggestions (Lynxterm Settings, AI apps)."
    : settings.noProposeHosts.includes(hostKey(pane.target))
      ? "The user turned off command suggestions for this host."
      : pane.state !== "open"
        ? "This terminal isn't connected."
        : "";
  if (refused) return { text: `${refused} Tell them the command in chat instead.`, error: true };
  const problem = commandProblem(args?.command);
  if (problem) return { text: problem, error: true };
  const command = String(args!.command).trim();
  const reason = String(args?.reason ?? "")
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .trim()
    .slice(0, 300);
  if (pane.proposal)
    logActivity(pane.target, {
      kind: "ai",
      title: "AI suggestion replaced by a newer one",
      detail: pane.proposal.command,
    });
  // No shell integration seen: Lynxterm can't tell a prompt from a program reading input.
  pane.proposal = { command, reason, risks: risks(command), blind: !commandsOf(pane.term!).length };
  logActivity(pane.target, {
    kind: "ai",
    title: "AI suggested a command",
    detail: reason ? `${command}  # ${reason}` : command,
  });
  useToast().add({
    title: `AI suggests a command on ${hostName(pane.target)}`,
    description: command,
    icon: "i-ph-sparkle-duotone",
  });
  const warned = pane.proposal.risks;
  return {
    text: JSON.stringify(
      {
        shown: true,
        ...(warned.length && { warnedAbout: warned }),
        next: "Nothing runs until the user presses Run. Call list_commands or read_terminal later to see what happened.",
      },
      null,
      2,
    ),
  };
}

/** Card buttons. Run and Edit clear the typed line first (Ctrl-U). */
async function answerProposal(p: Pane, how: "run" | "edit" | "dismiss" | "off") {
  const s = p.proposal;
  if (!s) return;
  const settings = useSettings();
  const off = !settings.aiPropose || settings.noProposeHosts.includes(hostKey(p.target));
  if (off && how !== "dismiss") return void (p.proposal = undefined);
  if (how === "run" || how === "edit") {
    const toast = useToast();
    if (p.state !== "open" || p.session === undefined)
      return void toast.add({ title: "This terminal isn't connected", color: "warning" });
    if (p.term?.buffer.active.type === "alternate")
      return void toast.add({
        title: "A full-screen app is open. Close it first.",
        color: "warning",
      });
    // Still running: typing goes to it. Fine inside sudo -i or a nested shell, so ask.
    const last = p.term && commandsOf(p.term).at(-1);
    if (last && last.end === undefined) {
      const ok = await askConfirm({
        title: "A command is still running",
        description:
          "What Lynxterm types goes to it, not to a new prompt. Fine if it's a shell (sudo -i, su, ssh).",
        detail: last.command,
        label: "Type it anyway",
      });
      if (!ok || p.proposal !== s) return;
    }
    // Ctrl-E then Ctrl-U: bash's Ctrl-U only kills left of the cursor.
    invoke("ssh_write", {
      id: p.session,
      data: `\x05\x15${s.command}${how === "run" ? "\r" : ""}`,
    });
    p.term?.focus();
  }
  if (how === "off") {
    setIn("noProposeHosts", hostKey(p.target), true);
    for (const o of useSessions().panes.value)
      if (o !== p && o.proposal && hostKey(o.target) === hostKey(p.target)) o.proposal = undefined;
  }
  const title = {
    run: "Ran AI suggestion",
    edit: "Put AI suggestion on the command line",
    dismiss: "Dismissed AI suggestion",
    off: "Turned off AI suggestions for this host",
  }[how];
  logActivity(p.target, { kind: "ai", title, detail: s.command });
  p.proposal = undefined;
}

function readQuery(args?: Args | null): Reply {
  const shared = useSessions().tabs.value.flatMap((t) => (t.db?.shared ? [t.db] : []));
  if (!shared.length)
    return {
      text: "No database is shared. The user can share one with the Share button in a database tab, on the right of Lynxterm.",
    };
  const n = count(args?.rows, 50, 500);
  const hide = (v: string | null) => v && hideSecrets(v);
  const out = shared.map((db) => {
    db.readAt = Date.now();
    const r = db.result;
    return {
      database: databaseName(db.saved),
      engine: ENGINES[db.saved.engine].label,
      ...(db.schema && { version: db.schema.version }),
      readOnly: !db.saved.writes,
      editor: hide(db.sql),
      ...(db.ran && { lastQuery: hide(db.ran) }),
      ...(db.running && { running: true }),
      ...(db.failed && { error: hide(db.failed) }),
      ...(r && {
        columns: r.columns,
        rows: r.rows.slice(0, n).map((row) => row.map(hide)),
        rowsFetched: r.rows.length,
        ...(r.capped && { moreRowsExist: true }),
        ...(r.affected !== null && !r.columns.length && { rowsChanged: r.affected }),
        ms: r.ms,
      }),
    };
  });
  return { text: JSON.stringify(out, null, 2) };
}

function answer({ tool, args }: Ask): Reply {
  if (tool === "read_log") return readLog(args);
  if (tool === "read_query") return readQuery(args);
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
  if (tool === "list_commands") return commands(pane.term!, args);
  if (tool === "propose_command") return propose(pane, args);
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
    useSessions().panes.value.forEach((p) => {
      p.shared = false;
      p.proposal = undefined;
    });
    useSessions().tabs.value.forEach((t) => t.db && (t.db.shared = false));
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
  answerProposal,
  retry: () => apply(useSettings().aiShare),
});
