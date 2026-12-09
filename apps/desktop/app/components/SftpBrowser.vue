<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";

export type Entry = { name: string; isDir: boolean; size: number };

const props = defineProps<{
  session?: number;
  /** Remote path to percent done, for files moving right now. */
  busy: Map<string, number>;
}>();
const emit = defineEmits<{
  download: [path: string, entry: Entry];
  grab: [e: PointerEvent, path: string, entry: Entry];
}>();

const path = ref("");
const entries = ref<Entry[]>([]);
const loading = ref(false);
const error = ref("");
const selected = ref("");

async function load(to = path.value) {
  if (props.session === undefined) return;
  loading.value = true;
  error.value = "";
  try {
    const listing = await invoke<{ path: string; entries: Entry[] }>("sftp_list", {
      id: props.session,
      path: to,
    });
    if (listing.path !== path.value) selected.value = "";
    path.value = listing.path;
    entries.value = listing.entries;
  } catch (e) {
    error.value = String(e);
  } finally {
    loading.value = false;
  }
}
watch(
  () => props.session,
  () => load(""),
  { immediate: true },
);

const join = (name: string) => `${path.value.replace(/\/$/, "")}/${name}`;
const up = () => load(path.value.replace(/\/[^/]*$/, "") || "/");
const atTop = computed(() => !path.value || path.value === "/");
const typed = ref("");
watch(path, (p) => (typed.value = p));

// Folder: one click opens. File: click selects, double click or button downloads.
function pick(entry: Entry) {
  if (entry.isDir) return load(join(entry.name));
  selected.value = entry.name;
}
function download(entry: Entry) {
  if (entry.isDir || props.busy.has(join(entry.name))) return;
  selected.value = entry.name;
  emit("download", join(entry.name), entry);
}
const current = computed(() => entries.value.find((e) => e.name === selected.value));

function size(n: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(Math.max(n, 1)) / Math.log(1024)));
  return `${i ? (n / 1024 ** i).toFixed(1) : n} ${units[i]}`;
}

defineExpose({ load, path });
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <form
      class="flex items-center gap-1 border-b border-default px-2 py-1.5"
      @submit.prevent="load(typed.trim() || '/')"
    >
      <UButton
        icon="i-ph-arrow-up"
        size="xs"
        variant="ghost"
        aria-label="Parent folder"
        :disabled="atTop"
        @click="up"
      />
      <UButton
        icon="i-ph-house-duotone"
        size="xs"
        variant="ghost"
        aria-label="Home folder"
        @click="load('')"
      />
      <UInput
        v-model="typed"
        size="xs"
        variant="ghost"
        placeholder="/"
        aria-label="Folder path"
        spellcheck="false"
        class="min-w-0 flex-1"
        :ui="{ base: 'font-mono text-xs' }"
      />
      <UButton
        icon="i-ph-arrows-clockwise"
        size="xs"
        variant="ghost"
        aria-label="Refresh"
        :loading="loading"
        @click="load()"
      />
    </form>

    <p v-if="session === undefined" class="p-4 text-sm text-muted">
      Waiting for the session to connect...
    </p>
    <div v-else-if="error" class="p-3">
      <UAlert color="error" variant="subtle" icon="i-ph-warning-circle-duotone" :title="error" />
    </div>
    <ul
      v-else
      role="listbox"
      :aria-label="`Files in ${path}`"
      class="min-h-0 flex-1 overflow-y-auto transition-opacity"
      :class="loading && 'opacity-60'"
      @keydown.enter="current && download(current)"
    >
      <li v-if="!atTop">
        <button
          class="flex min-h-10 w-full items-center gap-2.5 border-b border-muted px-3.5 py-1.5 text-left hover:bg-elevated"
          title="Parent folder"
          @click="up"
        >
          <UIcon name="i-ph-arrow-elbow-left-up" class="size-4 shrink-0 text-muted" />
          <span class="font-mono text-xs">..</span>
        </button>
      </li>
      <li
        v-for="entry in entries"
        :key="entry.name"
        role="option"
        :aria-selected="selected === entry.name"
        class="group relative flex items-center border-b border-muted transition-colors"
        :class="selected === entry.name ? 'bg-accented' : 'hover:bg-elevated'"
      >
        <button
          class="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 py-1.5 pl-3.5 text-left select-none"
          :title="
            entry.isDir ? 'Open folder' : 'Double click to download. Drag to the other host to copy'
          "
          @click="pick(entry)"
          @dblclick="download(entry)"
          @pointerdown="!entry.isDir && emit('grab', $event, join(entry.name), entry)"
        >
          <UIcon
            :name="entry.isDir ? 'i-ph-folder-duotone' : 'i-ph-file-duotone'"
            class="size-4 shrink-0"
            :class="entry.isDir || selected === entry.name ? 'text-primary' : 'text-muted'"
          />
          <span class="min-w-0 flex-1 truncate font-mono text-xs">{{ entry.name }}</span>
          <span v-if="busy.has(join(entry.name))" class="font-mono text-[11px] text-primary"
            >{{ busy.get(join(entry.name)) }}%</span
          >
          <span v-else-if="!entry.isDir" class="font-mono text-[11px] text-dimmed">{{
            size(entry.size)
          }}</span>
        </button>
        <UButton
          v-if="!entry.isDir"
          icon="i-ph-download-simple-duotone"
          size="xs"
          variant="ghost"
          :aria-label="`Download ${entry.name}`"
          title="Download to your Downloads folder"
          class="mr-2"
          :class="
            !busy.has(join(entry.name)) &&
            selected !== entry.name &&
            'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
          "
          :loading="busy.has(join(entry.name))"
          @click="download(entry)"
        />
        <span
          v-if="busy.has(join(entry.name))"
          aria-hidden="true"
          class="absolute bottom-0 left-0 h-0.5 bg-primary transition-[width]"
          :style="{ width: `${busy.get(join(entry.name))}%` }"
        />
      </li>
      <li v-if="!loading && !entries.length" class="p-3 text-sm text-muted">Empty folder</li>
    </ul>
  </div>
</template>
