<script setup lang="ts">
import { Channel, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import type { Entry } from "~/components/SftpBrowser.vue";
import type { SshTarget } from "~/components/SshTerminal.vue";

const props = defineProps<{ session?: number; target?: SshTarget }>();
const emit = defineEmits<{ close: [] }>();
const toast = useToast();
const { panes } = useSessions();

// Second side: any other open session, for copying host to host.
const peerKey = ref(-1);
const peers = computed(() =>
  panes.value.filter((p) => p.session !== undefined && p.session !== props.session),
);
const peer = computed(() => peers.value.find((p) => p.key === peerKey.value));
const peerItems = computed(() => [
  { label: "One host", value: -1 },
  ...peers.value.map((p) => ({ label: hostName(p.target), value: p.key })),
]);

const top = useTemplateRef("top");
const bottom = useTemplateRef("bottom");
const sides = computed(() => [
  { session: props.session, target: props.target, view: top.value },
  { session: peer.value?.session, target: peer.value?.target, view: bottom.value },
]);

type Transfer = {
  id: number;
  session?: number;
  path: string;
  label: string;
  done: number;
  total: number;
  error?: string;
};
const transfers = ref<Transfer[]>([]);
let nextId = 0;
const pct = (t: Transfer) => (t.total ? Math.min(100, Math.round((t.done / t.total) * 100)) : 0);
/** Per side: remote path to percent done. */
const busyOn = (session?: number) =>
  new Map(
    transfers.value.filter((t) => !t.error && t.session === session).map((t) => [t.path, pct(t)]),
  );

async function run<T>(
  t: Omit<Transfer, "id" | "done" | "error">,
  cmd: string,
  args: Record<string, unknown>,
  log: { target?: SshTarget; kind: Activity["kind"]; title: string; detail: string },
) {
  const id = nextId++;
  transfers.value.push({ ...t, id, done: 0 });
  const live = transfers.value.find((x) => x.id === id)!;
  const progress = new Channel<number>();
  progress.onmessage = (n) => (live.done = n);
  const drop = () => (transfers.value = transfers.value.filter((x) => x.id !== id));
  try {
    const out = await invoke<T>(cmd, { ...args, progress });
    live.done = live.total;
    setTimeout(drop, 1200);
    if (log.target)
      logActivity(log.target, { kind: log.kind, title: log.title, detail: log.detail });
    return out;
  } catch (e) {
    live.error = String(e);
    if (log.target)
      logActivity(log.target, {
        kind: log.kind,
        title: `${log.title} failed`,
        detail: String(e),
        ok: false,
      });
  }
}

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
const dirOf = (p: string) => p.replace(/\/[^/]*$/, "") || "/";

async function download(side: number, path: string, entry: Entry) {
  const { session, target } = sides.value[side]!;
  const saved = await run<string>(
    { session, path, label: `Downloading ${entry.name}`, total: entry.size },
    "sftp_download",
    { id: session, path },
    { target, kind: "download", title: `Downloaded ${entry.name}`, detail: `from ${dirOf(path)}` },
  );
  if (saved)
    toast.add({ title: "Downloaded", description: saved, icon: "i-ph-download-simple-duotone" });
}

async function copy(from: number, path: string, entry: Entry) {
  const src = sides.value[from]!;
  const dst = sides.value[1 - from]!;
  const dir = dst.view?.path;
  if (dst.session === undefined || src.session === undefined || !dir) return;
  const ok = await run(
    {
      session: src.session,
      path,
      label: `Copying ${entry.name} to ${hostName(dst.target!)}`,
      total: entry.size,
    },
    "sftp_copy",
    { from: src.session, path, to: dst.session, dir },
    {
      target: src.target,
      kind: "upload",
      title: `Copied ${entry.name} to ${hostName(dst.target!)}`,
      detail: `${dirOf(path)} to ${dir}`,
    },
  );
  if (ok !== undefined) dst.view?.load();
}

// Pointer drag between sides; HTML5 drag is eaten by Tauri's file drop on Windows.
const drag = ref<{
  from: number;
  path: string;
  entry: Entry;
  x: number;
  y: number;
  over?: number;
}>();
let startX = 0;
let startY = 0;
const sideAt = (x: number, y: number) => {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-sftp-side]");
  return el ? Number(el.dataset.sftpSide) : undefined;
};
function grab(from: number, e: PointerEvent, path: string, entry: Entry) {
  if (e.button !== 0 || !peer.value) return;
  [startX, startY] = [e.clientX, e.clientY];
  const move = (m: PointerEvent) => {
    if (!drag.value && Math.hypot(m.clientX - startX, m.clientY - startY) < 6) return;
    drag.value = {
      from,
      path,
      entry,
      x: m.clientX,
      y: m.clientY,
      over: sideAt(m.clientX, m.clientY),
    };
  };
  window.addEventListener("pointermove", move);
  window.addEventListener(
    "pointerup",
    () => {
      window.removeEventListener("pointermove", move);
      const d = drag.value;
      drag.value = undefined;
      if (d && d.over !== undefined && d.over !== d.from) copy(d.from, d.path, d.entry);
    },
    { once: true },
  );
}

// Files from desktop: land on side under the cursor.
const dropOn = ref<number>();
let unlisten: (() => void) | undefined;
onMounted(async () => {
  unlisten = await getCurrentWebview().onDragDropEvent(async ({ payload }) => {
    if (payload.type === "leave") return (dropOn.value = undefined);
    const at =
      sideAt(payload.position.x / devicePixelRatio, payload.position.y / devicePixelRatio) ?? 0;
    if (payload.type === "over" || payload.type === "enter") return (dropOn.value = at);
    dropOn.value = undefined;
    const { session, target, view } = sides.value[at]!;
    if (session === undefined || !view?.path) return;
    const dir = view.path;
    await Promise.all(
      payload.paths.map((local) =>
        run(
          {
            session,
            path: `${dir}/${baseName(local)}`,
            label: `Uploading ${baseName(local)}`,
            total: 0,
          },
          "sftp_upload",
          { id: session, local, dir },
          { target, kind: "upload", title: `Uploaded ${baseName(local)}`, detail: `to ${dir}` },
        ),
      ),
    );
    view.load();
  });
});
onBeforeUnmount(() => unlisten?.());
watch(peer, (p) => p || (peerKey.value = -1));
</script>

<template>
  <ToolPanel title="SFTP" :chip="target && hostName(target)" @close="emit('close')">
    <div class="flex min-h-0 flex-1 flex-col">
      <div
        data-sftp-side="0"
        class="flex min-h-0 flex-1 flex-col"
        :class="
          (dropOn === 0 || (drag && drag.from === 1 && drag.over === 0)) &&
          'ring-2 ring-primary ring-inset'
        "
      >
        <SftpBrowser
          ref="top"
          :session="session"
          :busy="busyOn(session)"
          @download="(p, e) => download(0, p, e)"
          @grab="(ev, p, e) => grab(0, ev, p, e)"
        />
      </div>

      <div class="flex items-center gap-2 border-y border-default bg-sunken px-3.5 py-1.5">
        <UIcon name="i-ph-arrows-down-up" class="size-4 shrink-0 text-muted" />
        <USelect
          v-if="peers.length"
          v-model="peerKey"
          :items="peerItems"
          size="xs"
          variant="ghost"
          aria-label="Second host to copy files with"
          class="min-w-0 flex-1"
        />
        <span v-else class="py-1 text-xs text-dimmed"
          >Open another session to copy files between hosts</span
        >
      </div>

      <div
        v-if="peer"
        data-sftp-side="1"
        class="flex min-h-0 flex-1 flex-col"
        :class="
          (dropOn === 1 || (drag && drag.from === 0 && drag.over === 1)) &&
          'ring-2 ring-primary ring-inset'
        "
      >
        <SftpBrowser
          ref="bottom"
          :session="peer.session"
          :busy="busyOn(peer.session)"
          @download="(p, e) => download(1, p, e)"
          @grab="(ev, p, e) => grab(1, ev, p, e)"
        />
      </div>
    </div>

    <ul v-if="transfers.length" class="flex flex-col gap-2 border-t border-default px-3.5 py-2.5">
      <li v-for="t in transfers" :key="t.id" class="flex flex-col gap-1 text-xs">
        <div class="flex items-center gap-2">
          <span class="min-w-0 flex-1 truncate" :class="t.error ? 'text-error' : 'text-toned'">{{
            t.error || t.label
          }}</span>
          <span v-if="!t.error && t.total" class="font-mono text-dimmed">{{ pct(t) }}%</span>
          <UButton
            v-if="t.error"
            icon="i-ph-x"
            size="xs"
            variant="ghost"
            aria-label="Dismiss"
            @click="transfers = transfers.filter((x) => x !== t)"
          />
        </div>
        <UProgress v-if="!t.error" :model-value="t.total ? pct(t) : null" size="xs" />
      </li>
    </ul>
    <p
      v-else
      class="border-t border-dashed border-default px-3.5 py-2.5 text-center text-xs text-dimmed"
    >
      Double click a file to download it. Drop files from your desktop to upload.
      <template v-if="peer">Drag files between hosts to copy.</template>
    </p>

    <Teleport to="body">
      <div
        v-if="drag"
        class="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-md bg-elevated px-2 py-1 font-mono text-xs shadow-lg ring ring-default"
        :style="{ left: `${drag.x + 12}px`, top: `${drag.y + 8}px` }"
      >
        <UIcon name="i-ph-file-duotone" class="size-4 text-primary" />
        {{ drag.entry.name }}
      </div>
    </Teleport>
  </ToolPanel>
</template>
