<script setup lang="ts">
import { Channel, invoke } from "@tauri-apps/api/core";
import { useNow } from "@vueuse/core";
import {
  LEVELS,
  logBook,
  service,
  spark,
  values,
  type Group,
  type Level,
} from "~/composables/logBook";
import type { LogSource } from "~/composables/useLogs";

const { logs, save, remove } = useLogs();
const settings = useSettings();
const { sharedLog, logReadAt } = useAiShare();
const { hosts } = useHosts();
const view = useView();
const { filter, shown } = useFilter(
  () => logs.value,
  (s) => `${sourceLine(s)} ${hostById(s.hostId) ? hostName(hostById(s.hostId)!) : ""}`,
);
const selected = ref<string | null>(null);
const source = computed(() => logs.value.find((s) => s.id === selected.value));
const adding = ref(false);
watch(
  logs,
  (l) => {
    if (!adding.value && !source.value) selected.value = l[0]?.id ?? null;
  },
  { immediate: true },
);

const draft = reactive({
  hostId: "",
  kind: "file" as "file" | "docker" | "swarm" | "journal",
  project: "",
  path: "",
});
const common = ["/var/log/syslog", "/var/log/auth.log", "/var/log/nginx/access.log"];
const NAME = /^[A-Za-z0-9][\w.@:-]*$/;
const draftProject = () => (["docker", "swarm"].includes(draft.kind) ? draft.project.trim() : "");
const draftError = computed(() => {
  const words = draft.path.trim().split(/\s+/).filter(Boolean);
  const project = draftProject();
  if (draft.kind === "file")
    return looksLikeCommand(draft.path)
      ? "This looks like a command. Pick Docker, Swarm or Journal as the source, or type a file path."
      : "";
  if (![...words, project].filter(Boolean).every((w) => NAME.test(w)))
    return "Names only: letters, digits and _ . @ : -, starting with a letter or digit.";
  if (words.length > 1 && !project && draft.kind !== "swarm")
    return draft.kind === "docker"
      ? "One container, or fill in the Compose project to list services."
      : "One unit.";
  return "";
});
function newLog() {
  Object.assign(draft, {
    hostId: source.value?.hostId ?? hosts.value[0]?.id ?? "",
    kind: "file",
    project: "",
    path: "",
  });
  adding.value = true;
}
async function add() {
  const path = draft.path.trim().replace(/\s+/g, " ");
  const project = draftProject();
  if ((!path && !project) || draftError.value) return;
  const kind = draft.kind === "file" ? undefined : draft.kind;
  selected.value = await save({
    hostId: draft.hostId,
    path,
    ...(kind && { kind }),
    ...(project && { project }),
  });
  adding.value = false;
}
async function forget(s: LogSource) {
  const h = hostById(s.hostId);
  const ok = await askConfirm({
    title: `Delete ${logTitle(s)}?`,
    description: "Removes it from your vault on every device. Nothing on the server changes.",
    detail: `${h ? hostName(h) : "No host"}: ${sourceLine(s)}`,
  });
  if (!ok) return;
  close();
  selected.value = null;
  await remove(s.id!);
}

const STRICTNESS = { strict: 1, normal: 0.7, loose: 0.5 };
const strictness = ref<keyof typeof STRICTNESS>("normal");
// Plain object, not reactive: thousands of lines a second. `version` redraws.
let book = logBook();
const version = ref(0);
let redraw = 0;
const later = () =>
  (redraw ||= window.setTimeout(() => {
    redraw = 0;
    version.value++;
  }, 200));

const state = ref<"idle" | "connecting" | "live" | "ended" | "error">("idle");
const error = ref("");
const live = ref<string | null>(null);
const opened = ref(0);
const paused = ref(false);
/** Docker, swarm, journal: Lynxterm reruns the command when it exits. */
const runner = reactive({ exited: false, code: 0, runs: 0 });
let queue: [string, number][] = [];
let tail: number | null = null;
let run = 0;

function close() {
  if (sharedLog.value && sharedLog.value.id === live.value) sharedLog.value = null;
  run++;
  if (tail !== null) invoke("logs_stop", { id: tail });
  tail = null;
  live.value = null;
  state.value = "idle";
}

async function open(s: LogSource) {
  // Reconnect keeps sharing; book getter follows the new book.
  const kept = sharedLog.value?.id === s.id ? sharedLog.value : null;
  close();
  sharedLog.value = kept;
  const mine = run;
  book = logBook(STRICTNESS[strictness.value]);
  reset();
  opened.value = Date.now();
  queue = [];
  paused.value = false;
  Object.assign(runner, { exited: false, code: 0, runs: 0 });
  live.value = s.id!;
  state.value = "connecting";
  version.value++;
  const decoder = new TextDecoder();
  let rest = "";
  // Status lines from Lynxterm's loop; the source can't guess it.
  const mark = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  const status = (line: string) => {
    const m = line.startsWith(`\x1e${mark} `) && line.slice(mark.length + 2).split(" ");
    if (!m) return line;
    if (m[0] === "run") Object.assign(runner, { exited: false, runs: runner.runs + 1 });
    if (m[0] !== "exit") return null;
    Object.assign(runner, { exited: true, code: Number(m[1]) });
    return `WARN lynxterm: ${sourceLine(s)} exited with code ${m[1]}, running it again`;
  };
  const onData = new Channel<ArrayBuffer>((buf) => {
    if (mine !== run) return;
    // Empty frame: ended. Keep its unfinished last line and anything queued while paused.
    const end = !buf.byteLength;
    const split = (rest + decoder.decode(buf, { stream: !end })).split(/\r?\n/);
    rest = end ? "" : split.pop()!;
    const lines = split.map(status).filter((l) => l !== null);
    const at = Date.now();
    if (paused.value && !end)
      return void queue.push(...lines.map((l): [string, number] => [l, at]));
    if (end) {
      if (paused.value) follow();
      state.value = "ended";
    }
    for (const l of lines) book.push(l, at);
    later();
  });
  try {
    const id = await invoke<number>("logs_tail", {
      hostId: s.hostId,
      path: s.path,
      kind: s.kind ?? "",
      project: s.project ?? "",
      mark,
      onData,
    });
    if (mine !== run) return void invoke("logs_stop", { id });
    tail = id;
    if (state.value === "connecting") state.value = "live";
  } catch (e) {
    if (mine !== run) return;
    error.value = String(e);
    state.value = "error";
  }
}
onBeforeUnmount(close);

const sharing = computed(() => !!live.value && sharedLog.value?.id === live.value);
function toggleShare() {
  const s = source.value;
  if (sharing.value || !s) return void (sharedLog.value = null);
  const h = hostById(s.hostId);
  sharedLog.value = {
    id: s.id!,
    source: `${s.kind ?? "file"}: ${sourceLine(s)}`,
    host: h ? hostName(h) : "a host no longer saved",
    book: () => book,
    state: () =>
      state.value !== "live"
        ? state.value
        : runner.exited
          ? `exited with code ${runner.code}, Lynxterm runs it again with backoff up to 60 s`
          : paused.value
            ? "paused"
            : "following",
    ...(s.kind && { runs: () => runner.runs }),
  };
}

function follow() {
  paused.value = !paused.value;
  if (paused.value) return;
  for (const [l, at] of queue) book.push(l, at);
  queue = [];
  version.value++;
}
watch(strictness, (s) => {
  book.regroup(STRICTNESS[s]);
  reset();
  version.value++;
});

const levels: { id: Level; label: string; dot: string; bar: string; text: string }[] = [
  { id: "error", label: "Error", dot: "bg-error", bar: "var(--ui-error)", text: "text-error" },
  { id: "warn", label: "Warn", dot: "bg-warning", bar: "var(--ui-warning)", text: "text-warning" },
  { id: "info", label: "Info", dot: "bg-info", bar: "var(--ui-info)", text: "text-info" },
  {
    id: "debug",
    label: "Debug",
    dot: "bg-(--ui-text-dimmed)",
    bar: "var(--ui-border-accented)",
    text: "text-dimmed",
  },
];
const levelOf = (l: Level) => levels.find((x) => x.id === l)!;
const on = ref<Level[]>([...LEVELS]);
const toggleLevel = (l: Level) =>
  (on.value = on.value.includes(l) ? on.value.filter((x) => x !== l) : [...on.value, l]);

const mode = ref<"patterns" | "lines">("patterns");
const search = ref("");
const sort = ref<"most" | "rare" | "new">("most");
// Group ids: groups themselves stay raw.
const expanded = ref<number | null>(null);
const hidden = ref<number[]>([]);
const only = ref<number | null>(null);
const traceOpen = ref(false);
/** Service filter, `shop_api`; null all. Compose, swarm. */
const svc = ref<string | null>(null);
function reset() {
  expanded.value = only.value = svc.value = null;
  hidden.value = [];
}

const now = useNow({ interval: 1000 });
const groups = computed(() => {
  void version.value;
  return [...book.groups];
});
const total = computed(() => {
  void version.value;
  return book.total;
});
const byId = (id: number | null) => groups.value.find((g) => g.id === id);
const template = (g: Group) => g.tokens.join(" ");
/** Group's lines, service filter applied. Sparkline, last seen stay whole group. */
const countOf = (g: Group) => (svc.value === null ? g.count : (g.services.get(svc.value) ?? 0));
const levelCount = (l: Level) =>
  groups.value.reduce((n, g) => n + (g.level === l ? countOf(g) : 0), 0);
/** Busiest first; row shows from two. */
const services = computed(() => {
  const m = new Map<string, { n: number; errors: number }>();
  for (const g of groups.value)
    for (const [s, n] of g.services) {
      const c = m.get(s) ?? { n: 0, errors: 0 };
      c.n += n;
      if (g.level === "error") c.errors += n;
      m.set(s, c);
    }
  return [...m].sort((a, b) => b[1].n - a[1].n);
});
/** Swarm: stack prefix off, `shop_api` shows `api`. */
const serviceLabel = (s: string) => {
  const p = source.value?.kind === "swarm" && source.value.project && `${source.value.project}_`;
  return p && s.startsWith(p) ? s.slice(p.length) : s;
};
const shownTotal = computed(() =>
  svc.value === null ? total.value : (services.value.find(([s]) => s === svc.value)?.[1].n ?? 0),
);
const patternCount = computed(() => groups.value.filter((g) => countOf(g) > 0).length);
const rows = computed(() => {
  const q = search.value.trim().toLowerCase();
  const list = groups.value.filter(
    (g) =>
      on.value.includes(g.level) &&
      countOf(g) > 0 &&
      !hidden.value.includes(g.id) &&
      (!q || template(g).toLowerCase().includes(q)),
  );
  const by = {
    most: (a: Group, b: Group) => countOf(b) - countOf(a),
    rare: (a: Group, b: Group) => countOf(a) - countOf(b),
    new: (a: Group, b: Group) => b.first - a.first,
  }[sort.value];
  // ponytail: top 300 drawn, virtual list if people need the long tail.
  const top = list.sort(by).slice(0, 300);
  // Expanded one stays drawn, even past the cap (Similar from Lines).
  const pinned = byId(expanded.value);
  return pinned && !top.includes(pinned) ? [...top, pinned] : top;
});

const detail = computed(() => {
  void version.value;
  const g = byId(expanded.value);
  if (!g) return null;
  const mine = book.lines.filter(
    (e) => e.group === g && (svc.value === null || service(e.source) === svc.value),
  );
  const vars = values(g, mine).map((v) => ({
    ...v,
    top: v.top.map(([v, n]) => ({ v, pct: Math.round((100 * n) / mine.length) })),
  }));
  return { g, vars, samples: mine.slice(-3).reverse(), kept: mine.length };
});

const shownLines = computed(() => {
  void version.value;
  const q = search.value.trim().toLowerCase();
  const out: { e: (typeof book.lines)[number]; repeat: number }[] = [];
  for (const e of book.lines) {
    if (!on.value.includes(e.level) || hidden.value.includes(e.group.id)) continue;
    if (svc.value !== null && service(e.source) !== svc.value) continue;
    if (
      (only.value !== null && e.group.id !== only.value) ||
      (q && !e.raw.toLowerCase().includes(q))
    )
      continue;
    const last = out.at(-1);
    if (
      last &&
      last.e.group === e.group &&
      last.e.text === e.text &&
      !e.more.length &&
      !last.e.more.length
    ) {
      last.e = e;
      last.repeat++;
    } else out.push({ e, repeat: 1 });
  }
  return out.slice(-500);
});

const pane = useTemplateRef<HTMLElement>("pane");
const toBottom = () =>
  nextTick(() => pane.value && (pane.value.scrollTop = pane.value.scrollHeight));
// Lines mode only: else refilters every line each redraw.
watch(
  () => mode.value === "lines" && shownLines.value,
  (shown) => {
    const el = pane.value;
    if (shown && el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) toBottom();
  },
);
watch(mode, (m) => m === "lines" && toBottom());
function showLines(g: Group) {
  only.value = g.id;
  mode.value = "lines";
}
function similar(g: Group) {
  search.value = "";
  expanded.value = g.id;
  mode.value = "patterns";
}

const chips: Record<string, string> = {
  num: "bg-info/12 text-info",
  ip: "bg-primary/12 text-primary",
  uuid: "bg-success/12 text-success",
  hex: "bg-success/12 text-success",
  path: "bg-elevated text-toned",
  "*": "bg-elevated text-toned",
};
const parts = (text: string) =>
  text.split(/(<[a-z*]+>)/).map((t) => {
    const name = t.match(/^<([a-z*]+)>$/)?.[1];
    return name ? { text: name === "*" ? "any" : name, chip: chips[name] } : { text: t };
  });
const PatternText = (p: { text: string; chip: string }) =>
  parts(p.text).map((t) => (t.chip ? h("span", { class: [p.chip, t.chip] }, t.text) : t.text));
const sparkPath = (g: Group) => {
  const values = spark(g, now.value.getTime());
  const max = Math.max(1, ...values);
  const pts = values.map((v, i) => `${i} ${20 - (18 * v) / max}`);
  return { line: `M${pts.join("L")}`, area: `M0 20L${pts.join("L")}L29 20Z` };
};
const cols =
  "grid-cols-[minmax(0,1fr)_64px_44px] @2xl:grid-cols-[minmax(0,1fr)_96px_72px_48px_52px]";
const fmt = (n: number) => n.toLocaleString("en-US");
const share = (n: number) => {
  const pct = (100 * n) / Math.max(1, shownTotal.value);
  return pct < 1 ? "<1%" : `${Math.round(pct)}%`;
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const clock = (at: number) => new Date(at).toTimeString().slice(0, 8);
const ago = (at: number) => {
  const s = Math.max(0, Math.round((now.value.getTime() - at) / 1000));
  if (s < 5) return "now";
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};

// Starts once Logs is shown, then keeps counting while elsewhere. Last: runs at once.
watch(
  () => (view.value === "logs" && !adding.value ? source.value : undefined),
  (s) => s && s.id !== live.value && open(s),
  { immediate: true },
);
watch(source, (s) => !s && close());
// Deleted on another device while tailing.
watch(logs, (l) => live.value && !l.some((s) => s.id === live.value) && close());
</script>

<template>
  <div class="flex min-h-0">
    <ListColumn v-model:filter="filter" title="Logs" :count="logs.length" :empty="!shown.length">
      <template #actions>
        <UButton
          color="primary"
          icon="i-ph-plus"
          label="New"
          aria-label="New log"
          size="sm"
          :disabled="!hosts.length"
          @click="newLog"
        />
      </template>
      <ListRow
        v-for="s in shown"
        :key="s.id"
        :title="logTitle(s)"
        :subtitle="sourceLine(s)"
        :selected="!adding && selected === s.id"
        @select="
          selected = s.id!;
          adding = false;
        "
      >
        <HostChip :host="hostById(s.hostId)" />
        <UBadge
          v-if="live === s.id && state === 'live'"
          label="live"
          color="success"
          variant="soft"
          size="sm"
        />
      </ListRow>
      <template #empty>
        <EmptyState
          icon="i-ph-scroll-duotone"
          :filtered="!!logs.length"
          title="No logs yet"
          :text="
            hosts.length
              ? 'Pick a host and a file to watch it live and fold repeats into patterns.'
              : 'Save a host first; logs are read over SSH.'
          "
        />
      </template>
    </ListColumn>

    <main v-if="adding" class="pane max-w-[760px]">
      <h2 class="t-heading">Open a log</h2>
      <form class="box gap-4 p-4" @submit.prevent="add">
        <div class="grid grid-cols-[minmax(0,220px)_minmax(0,1fr)] gap-4">
          <UFormField label="Host">
            <USelect v-model="draft.hostId" :items="hostItems" class="w-full" />
          </UFormField>
          <UFormField label="Source">
            <USelect
              v-model="draft.kind"
              :items="[
                { label: 'File', value: 'file' },
                { label: 'Docker', value: 'docker' },
                { label: 'Swarm', value: 'swarm' },
                { label: 'Journal', value: 'journal' },
              ]"
              class="w-full"
            />
          </UFormField>
        </div>
        <UFormField v-if="draft.kind === 'file'" label="File" :error="draftError || undefined">
          <UInput
            v-model="draft.path"
            placeholder="/var/log/app/api.log"
            required
            autofocus
            class="w-full font-mono"
          />
        </UFormField>
        <div v-else-if="draft.kind === 'docker'" class="grid grid-cols-2 gap-4">
          <UFormField label="Compose project" hint="Optional">
            <UInput v-model="draft.project" placeholder="shop" class="w-full font-mono" />
          </UFormField>
          <UFormField
            :label="draft.project.trim() ? 'Services' : 'Container'"
            :hint="draft.project.trim() ? 'Empty for all' : undefined"
            :error="draftError || undefined"
          >
            <UInput
              v-model="draft.path"
              :placeholder="draft.project.trim() ? 'api web nginx' : 'web-1'"
              :required="!draft.project.trim()"
              autofocus
              class="w-full font-mono"
            />
          </UFormField>
        </div>
        <div v-else-if="draft.kind === 'swarm'" class="grid grid-cols-2 gap-4">
          <UFormField label="Stack" hint="Optional">
            <UInput v-model="draft.project" placeholder="shop" class="w-full font-mono" />
          </UFormField>
          <UFormField
            label="Services"
            :hint="draft.project.trim() ? 'Empty for all' : undefined"
            :error="draftError || undefined"
          >
            <UInput
              v-model="draft.path"
              :placeholder="draft.project.trim() ? 'api web' : 'shop_api shop_web'"
              :required="!draft.project.trim()"
              autofocus
              class="w-full font-mono"
            />
          </UFormField>
        </div>
        <UFormField v-else label="systemd unit" :error="draftError || undefined">
          <UInput
            v-model="draft.path"
            placeholder="nginx.service"
            required
            autofocus
            class="w-full font-mono"
          />
        </UFormField>
        <div v-if="draft.kind === 'file'" class="flex flex-wrap items-center gap-1.5">
          <span class="mr-1 text-xs text-dimmed">Common</span>
          <UButton
            v-for="p in common"
            :key="p"
            :label="p"
            size="xs"
            variant="outline"
            class="font-mono"
            @click="draft.path = p"
          />
        </div>
        <div class="flex items-center gap-3">
          <span class="text-xs text-dimmed">{{
            draft.kind === "file"
              ? "Reads with tail; nothing on the server changes."
              : draft.kind === "docker"
                ? "Reads with docker logs, follows recreated containers. SSH user needs Docker access."
                : draft.kind === "swarm"
                  ? "Reads with docker service logs, every replica on every node. Host must be a manager node."
                  : "Reads with journalctl; nothing on the server changes."
          }}</span>
          <UButton label="Cancel" variant="ghost" class="ml-auto" @click="adding = false" />
          <UButton
            color="primary"
            type="submit"
            label="Open"
            icon="i-ph-play-duotone"
            :disabled="!draft.hostId || !!draftError"
          />
        </div>
      </form>
    </main>

    <main v-else-if="source" ref="pane" class="pane gap-3">
      <div class="flex flex-wrap items-center gap-3">
        <h2 class="t-heading">{{ logTitle(source) }}</h2>
        <HostChip :host="hostById(source.hostId)" />
        <UBadge
          v-if="state === 'live' && runner.exited"
          color="warning"
          variant="soft"
          :label="`exited ${runner.code}, retrying`"
        />
        <UBadge
          v-else-if="state === 'live'"
          :color="paused ? 'neutral' : 'success'"
          :variant="paused ? 'outline' : 'soft'"
          :label="paused ? 'paused' : 'following'"
        >
          <template #leading>
            <span
              class="size-1.5 rounded-full"
              :class="paused ? 'bg-(--ui-text-dimmed)' : 'animate-pulse bg-success'"
            />
          </template>
        </UBadge>
        <UBadge v-else-if="state === 'connecting'" label="connecting" variant="outline" />
        <UBadge v-else-if="state === 'ended'" label="stopped" variant="outline" />
        <div class="ml-auto flex flex-wrap items-center justify-end gap-2">
          <UFieldGroup size="sm">
            <UButton
              label="Patterns"
              icon="i-ph-stack-duotone"
              :variant="mode === 'patterns' ? 'soft' : 'outline'"
              :aria-pressed="mode === 'patterns'"
              @click="mode = 'patterns'"
            />
            <UButton
              label="Lines"
              icon="i-ph-rows"
              :variant="mode === 'lines' ? 'soft' : 'outline'"
              :aria-pressed="mode === 'lines'"
              @click="mode = 'lines'"
            />
          </UFieldGroup>
          <UButton
            v-if="state === 'live'"
            :label="paused ? 'Follow' : 'Pause'"
            :icon="paused ? 'i-ph-play' : 'i-ph-pause'"
            size="sm"
            variant="outline"
            @click="follow"
          />
          <UButton
            v-else-if="state === 'ended' || state === 'error'"
            label="Reconnect"
            icon="i-ph-arrow-clockwise"
            size="sm"
            variant="outline"
            @click="open(source)"
          />
          <UButton
            v-if="settings.aiShare && live === source.id"
            :label="sharing ? 'Shared' : 'Share'"
            size="sm"
            :color="sharing ? 'primary' : 'neutral'"
            :variant="sharing ? 'soft' : 'outline'"
            :aria-pressed="sharing"
            :title="
              sharing ? 'AI apps can read this log. Click to stop.' : 'Let AI apps read this log'
            "
            @click="toggleShare"
          >
            <template #leading>
              <!-- re-keyed on each read: flashes once -->
              <UIcon
                :key="logReadAt"
                name="i-ph-eye-duotone"
                class="size-4"
                :class="sharing && 'lt-read'"
              />
            </template>
          </UButton>
          <UButton label="Delete" size="sm" variant="ghost" @click="forget(source)" />
        </div>
      </div>
      <CopyText :text="sourceLine(source)" what="Source" class="-mt-2 self-start t-sub">{{
        sourceLine(source)
      }}</CopyText>

      <UAlert
        v-if="state === 'error'"
        color="error"
        variant="subtle"
        icon="i-ph-warning-duotone"
        :title="error"
      />

      <div class="flex flex-wrap items-center gap-2">
        <UInput
          v-model="search"
          icon="i-ph-magnifying-glass-duotone"
          :placeholder="mode === 'patterns' ? 'Search patterns' : 'Search lines'"
          size="sm"
          class="min-w-56 flex-1"
        />
        <UFieldGroup size="sm">
          <UButton
            v-for="l in levels"
            :key="l.id"
            :variant="on.includes(l.id) ? 'soft' : 'outline'"
            :aria-pressed="on.includes(l.id)"
            @click="toggleLevel(l.id)"
          >
            <span
              class="size-1.5 rounded-full"
              :class="on.includes(l.id) ? l.dot : 'bg-(--ui-text-dimmed)/40'"
            />
            {{ l.label }}
            <span class="font-mono text-[11px] text-dimmed tabular-nums">{{
              fmt(levelCount(l.id))
            }}</span>
          </UButton>
        </UFieldGroup>
        <USelect
          v-if="mode === 'patterns'"
          v-model="strictness"
          icon="i-ph-sliders-horizontal"
          :items="[
            { label: 'Strict', value: 'strict' },
            { label: 'Normal', value: 'normal' },
            { label: 'Loose', value: 'loose' },
          ]"
          size="sm"
          class="w-32"
          aria-label="Grouping strictness"
        />
      </div>

      <div
        v-if="services.length > 1"
        class="flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label="Filter by service"
      >
        <UButton
          size="xs"
          color="neutral"
          :variant="svc === null ? 'soft' : 'ghost'"
          :aria-pressed="svc === null"
          @click="svc = null"
        >
          All
          <span class="font-mono text-[11px] text-dimmed tabular-nums">{{ fmt(total) }}</span>
        </UButton>
        <UButton
          v-for="[s, c] in services"
          :key="s"
          size="xs"
          color="neutral"
          :variant="svc === s ? 'soft' : 'ghost'"
          :aria-pressed="svc === s"
          class="font-mono"
          @click="svc = svc === s ? null : s"
        >
          {{ serviceLabel(s) }}
          <span class="text-[11px] text-dimmed tabular-nums">{{ fmt(c.n) }}</span>
          <span v-if="c.errors" class="text-[11px] text-error tabular-nums"
            >{{ fmt(c.errors) }} err</span
          >
        </UButton>
      </div>

      <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted">
        <span
          ><b class="font-mono text-default">{{ fmt(shownTotal) }}</b> lines since
          {{ clock(opened) }}</span
        >
        <span
          ><b class="font-mono text-default">{{ fmt(patternCount) }}</b> patterns</span
        >
        <span v-if="hidden.length" class="flex flex-wrap items-center gap-1.5">
          <UIcon name="i-ph-eye-slash" class="size-3.5 text-dimmed" />
          <template v-for="h in hidden" :key="h">
            <UBadge v-if="byId(h)" variant="outline" size="sm" class="max-w-80 font-mono">
              <span class="truncate">
                <PatternText :text="template(byId(h)!)" chip="rounded px-0.5" />
              </span>
              <span class="text-dimmed">{{ fmt(byId(h)!.count) }}</span>
              <template #trailing>
                <UButton
                  icon="i-ph-x"
                  size="xs"
                  variant="link"
                  color="neutral"
                  class="-my-1 -mr-1.5 p-0.5"
                  aria-label="Show this pattern again"
                  @click="hidden = hidden.filter((x) => x !== h)"
                />
              </template>
            </UBadge>
          </template>
        </span>
        <UBadge
          v-if="mode === 'lines' && byId(only)"
          variant="soft"
          size="sm"
          class="max-w-80 font-mono"
        >
          <span class="truncate">Only {{ template(byId(only)!) }}</span>
          <template #trailing>
            <UButton
              icon="i-ph-x"
              size="xs"
              variant="link"
              color="neutral"
              class="-my-1 -mr-1.5 p-0.5"
              aria-label="Show all lines"
              @click="only = null"
            />
          </template>
        </UBadge>
        <UFieldGroup v-if="mode === 'patterns'" size="xs" class="ml-auto">
          <UButton
            v-for="s in [
              { id: 'most', label: 'Most' },
              { id: 'rare', label: 'Rare' },
              { id: 'new', label: 'Newest' },
            ] as const"
            :key="s.id"
            :label="s.label"
            :variant="sort === s.id ? 'soft' : 'outline'"
            :aria-pressed="sort === s.id"
            @click="sort = s.id"
          />
        </UFieldGroup>
      </div>

      <div v-if="mode === 'patterns'" class="@container card overflow-hidden">
        <div
          class="grid items-center gap-3 border-b border-default px-4 py-2 t-label"
          :class="cols"
        >
          <span>Pattern</span>
          <span class="hidden @2xl:block">Last 30 min</span>
          <span class="text-right">Count</span>
          <span class="hidden text-right @2xl:block">Share</span>
          <span class="text-right">Last</span>
        </div>
        <div v-for="g in rows" :key="g.id" class="border-b border-muted last:border-b-0">
          <button
            type="button"
            class="grid w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-row"
            :class="[cols, expanded === g.id && 'bg-row']"
            :style="{ boxShadow: `inset 3px 0 0 ${levelOf(g.level).bar}` }"
            :aria-expanded="expanded === g.id"
            @click="
              expanded = expanded === g.id ? null : g.id;
              traceOpen = false;
            "
          >
            <span class="flex min-w-0 items-center gap-2">
              <UIcon
                name="i-ph-caret-right"
                class="size-3 shrink-0 text-dimmed transition-transform"
                :class="expanded === g.id && 'rotate-90'"
              />
              <span class="truncate font-mono text-xs leading-6">
                <PatternText :text="template(g)" chip="rounded px-1 py-px font-medium" />
              </span>
              <UBadge v-if="g.fresh" label="new" color="primary" size="sm" class="shrink-0" />
              <UBadge
                v-if="g.trace"
                :label="`+${plural(g.trace, 'line')}`"
                icon="i-ph-stack"
                variant="outline"
                size="sm"
                class="shrink-0"
              />
            </span>
            <svg
              viewBox="0 0 29 20"
              preserveAspectRatio="none"
              class="hidden h-5 w-full @2xl:block"
              aria-hidden="true"
            >
              <g :class="levelOf(g.level).text">
                <path :d="sparkPath(g).area" fill="currentColor" opacity="0.15" />
                <path
                  :d="sparkPath(g).line"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.25"
                  vector-effect="non-scaling-stroke"
                />
              </g>
            </svg>
            <span class="text-right font-mono text-xs font-semibold tabular-nums">{{
              fmt(countOf(g))
            }}</span>
            <span class="hidden text-right font-mono text-xs text-muted tabular-nums @2xl:block">{{
              share(countOf(g))
            }}</span>
            <span
              class="text-right font-mono text-xs tabular-nums"
              :class="ago(g.last) === 'now' ? 'text-success' : 'text-muted'"
              >{{ ago(g.last) }}</span
            >
          </button>

          <div
            v-if="detail && detail.g === g"
            class="flex flex-col gap-3 bg-sunken px-4 pt-1 pb-4 pl-9"
          >
            <div class="flex flex-wrap gap-x-6 gap-y-1 text-xs text-muted">
              <span
                >First seen <b class="font-mono text-default">{{ clock(g.first) }}</b></span
              >
              <span
                >Last seen <b class="font-mono text-default">{{ clock(g.last) }}</b></span
              >
              <span
                >Level <b :class="levelOf(g.level).text">{{ levelOf(g.level).label }}</b></span
              >
              <span v-if="g.sources.size"
                >From
                <b class="font-mono text-default">{{
                  [...g.sources].map(([s, n]) => `${s} ${fmt(n)}`).join(", ")
                }}</b></span
              >
            </div>
            <div v-if="detail.vars.length" class="flex flex-col gap-1.5">
              <div
                v-for="(v, i) in detail.vars"
                :key="i"
                class="flex flex-wrap items-center gap-1.5"
              >
                <span class="max-w-60 truncate font-mono text-xs">
                  <PatternText :text="v.t" chip="rounded px-1 py-px font-medium" />
                </span>
                <UBadge
                  v-for="x in v.top"
                  :key="x.v"
                  variant="outline"
                  size="sm"
                  class="max-w-72 font-mono"
                >
                  <span class="truncate">{{ x.v }}</span>
                  <span class="text-dimmed">{{ x.pct }}%</span>
                </UBadge>
                <span v-if="v.more" class="text-xs text-dimmed">+{{ fmt(v.more) }} more</span>
              </div>
            </div>
            <div v-if="detail.samples.length" class="flex flex-col gap-1">
              <span class="t-label">Latest</span>
              <div
                class="overflow-x-auto rounded-md border border-default bg-default p-2 font-mono text-xs leading-5"
              >
                <template v-for="(e, i) in detail.samples" :key="i">
                  <div class="whitespace-pre">{{ e.raw }}</div>
                  <template v-if="e.more.length">
                    <div
                      v-for="(t, j) in traceOpen ? e.more : e.more.slice(0, 2)"
                      :key="j"
                      class="whitespace-pre text-dimmed"
                    >
                      {{ t }}
                    </div>
                    <button
                      v-if="!traceOpen && e.more.length > 2"
                      type="button"
                      class="pl-4 text-dimmed underline-offset-2 hover:text-default hover:underline"
                      @click="traceOpen = true"
                    >
                      {{ plural(e.more.length - 2, "more line") }}
                    </button>
                  </template>
                </template>
              </div>
            </div>
            <div class="flex flex-wrap gap-2">
              <UButton
                label="Show lines"
                icon="i-ph-rows"
                size="xs"
                variant="outline"
                :disabled="!detail.kept"
                @click="showLines(g)"
              />
              <UButton
                label="Hide"
                icon="i-ph-eye-slash"
                size="xs"
                variant="outline"
                @click="
                  hidden = [...hidden, g.id];
                  expanded = null;
                "
              />
              <UButton
                label="Copy pattern"
                icon="i-ph-copy"
                size="xs"
                variant="ghost"
                @click="copyText(template(g), 'Pattern copied')"
              />
            </div>
          </div>
        </div>
        <p v-if="!rows.length" class="p-6 text-center text-sm text-muted">
          {{
            state === "connecting"
              ? "Connecting..."
              : groups.length
                ? "No patterns match."
                : "Waiting for lines."
          }}
        </p>
      </div>

      <div v-else class="card overflow-hidden font-mono text-xs leading-6">
        <div
          v-for="({ e, repeat }, i) in shownLines"
          :key="i"
          class="group flex items-start gap-3 border-b border-muted px-4 py-0.5 [content-visibility:auto] last:border-b-0 hover:bg-row"
          :style="{ boxShadow: `inset 3px 0 0 ${levelOf(e.level).bar}` }"
        >
          <span class="shrink-0 text-dimmed tabular-nums">{{ clock(e.at) }}</span>
          <span class="w-11 shrink-0 font-semibold uppercase" :class="levelOf(e.level).text">{{
            e.level
          }}</span>
          <span class="min-w-0 flex-1">
            <span v-if="e.source" class="mr-2 text-dimmed">{{ e.source }}</span>
            <span class="break-all">{{ e.text }}</span>
            <UBadge
              v-if="repeat > 1"
              :label="`x${repeat}`"
              color="neutral"
              variant="soft"
              size="sm"
              class="ml-2 align-middle"
            />
            <span
              v-for="(t, j) in e.more.slice(0, 2)"
              :key="j"
              class="block whitespace-pre text-dimmed"
              >{{ t }}</span
            >
            <span v-if="e.more.length > 2" class="block pl-4 text-dimmed">{{
              plural(e.more.length - 2, "more line")
            }}</span>
          </span>
          <span class="hidden shrink-0 gap-1 group-hover:flex">
            <UButton
              label="Similar"
              icon="i-ph-stack"
              size="xs"
              variant="ghost"
              class="h-6"
              @click="similar(e.group)"
            />
            <UButton
              label="Hide"
              icon="i-ph-eye-slash"
              size="xs"
              variant="ghost"
              class="h-6"
              @click="hidden = [...hidden, e.group.id]"
            />
          </span>
        </div>
        <p v-if="!shownLines.length" class="p-6 text-center font-sans text-sm text-muted">
          {{ state === "connecting" ? "Connecting..." : "No lines yet." }}
        </p>
        <div
          v-if="state === 'live' && !paused"
          class="flex items-center gap-2 border-t border-default bg-sunken px-4 py-1.5 font-sans text-muted"
        >
          <span class="size-1.5 animate-pulse rounded-full bg-success" />
          Following, new lines appear here
        </div>
      </div>
    </main>

    <EmptyLogo v-else />
  </div>
</template>
