<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";

const { notes, save, remove } = useNotes();
const { url: syncUrl, skipped, images: workerImages, imagesOpen } = useSync();
const { filter, shown } = useFilter(
  () => notes.value,
  (n) => `${n.name} ${n.body}`,
);
const firstLine = (n: Note) => n.body.split("\n").find((l) => l.trim()) ?? "";
const { draft, submit, forget } = useDraft(notes, save, "Note saved", remove, (n) => ({
  title: `Delete ${n.name}?`,
  description: "Removes the note and its images from your vault on every device.",
  detail: firstLine(n),
}));

// Synced notes on a Worker without R2: other devices could never get the image.
const noR2 = computed(
  () => !!syncUrl.value && !skipped.value.includes("note") && workerImages.value === false,
);
const MAX = 50 * 1024 * 1024;

// Decrypted images as object URLs, this view only. "" while loading.
const srcs = reactive(new Map<string, string>());
const missing = reactive(new Set<string>());
onBeforeUnmount(() => srcs.forEach((u) => u && URL.revokeObjectURL(u)));

async function load(img: NoteImage) {
  if (srcs.has(img.id)) return;
  srcs.set(img.id, "");
  missing.delete(img.id);
  try {
    const bytes = await invoke<ArrayBuffer>("note_image", { id: img.id });
    srcs.set(img.id, URL.createObjectURL(new Blob([bytes], { type: img.mime })));
  } catch {
    srcs.delete(img.id);
    missing.add(img.id);
  }
}
watch(
  () => draft.value?.images,
  (list) => list?.forEach(load),
  { immediate: true },
);

const adding = ref(false);
const picker = ref<HTMLInputElement>();
const viewing = ref<NoteImage | null>(null);

function askR2() {
  useToast().add({
    title: "Connect R2 to add images",
    description: "Your Worker has no R2 bucket yet, so your other devices couldn't get them.",
    icon: "i-ph-image-duotone",
    actions: [
      { label: "How to connect", color: "primary", onClick: () => (imagesOpen.value = true) },
    ],
  });
}

async function add(files: File[]) {
  const images = files.filter((f) => f.type.startsWith("image/"));
  if (!images.length) return;
  if (noR2.value) return askR2();
  const note = draft.value!;
  await withBusy(adding, async () => {
    for (const f of images) {
      if (f.size > MAX) {
        useToast().add({ title: `${f.name} is over 50 MB`, color: "error" });
        continue;
      }
      const id = await invoke<string>("note_image_add", new Uint8Array(await f.arrayBuffer()));
      srcs.set(id, URL.createObjectURL(f));
      const image = { id, name: f.name || "Pasted image", mime: f.type, size: f.size };
      note.images = [...(note.images ?? []), image];
    }
  });
}

function onPaste(e: ClipboardEvent) {
  const files = [...(e.clipboardData?.files ?? [])];
  if (!files.some((f) => f.type.startsWith("image/"))) return;
  e.preventDefault();
  add(files);
}

function onPick() {
  add([...(picker.value?.files ?? [])]);
  picker.value!.value = "";
}

function retry(img: NoteImage) {
  missing.delete(img.id);
  load(img);
}
</script>

<template>
  <div class="flex min-h-0">
    <ListColumn v-model:filter="filter" title="Notes" :count="notes.length" :empty="!shown.length">
      <template #actions>
        <UButton
          color="primary"
          icon="i-ph-plus"
          label="New note"
          size="sm"
          @click="draft = { name: '', body: '', images: [] }"
        />
      </template>
      <ListRow
        v-for="n in shown"
        :key="n.id"
        :title="n.name"
        :subtitle="firstLine(n)"
        :selected="draft?.id === n.id"
        @select="draft = { ...n }"
      />
      <template #empty>
        <EmptyState
          icon="i-ph-note-duotone"
          :filtered="!!notes.length"
          title="No notes yet"
          text="Runbooks, license keys, the steps you always forget. Plain text and images, encrypted in your vault."
        />
      </template>
    </ListColumn>

    <main v-if="draft" :key="draft.id ?? 'new'" class="pane max-w-[760px]">
      <div class="flex flex-wrap items-center gap-3">
        <h2 class="t-heading">{{ draft.name || "New note" }}</h2>
        <div v-if="draft.id" class="ml-auto flex flex-wrap gap-2">
          <UButton
            icon="i-ph-copy-duotone"
            label="Copy"
            variant="outline"
            @click="copyText(draft.body, 'Note copied')"
          />
          <UButton
            icon="i-ph-copy-duotone"
            label="Duplicate"
            variant="ghost"
            @click="
              draft = {
                name: `${draft.name} copy`,
                body: draft.body,
                images: [...(draft.images ?? [])],
              }
            "
          />
          <UButton icon="i-ph-trash-duotone" label="Delete" variant="ghost" @click="forget" />
        </div>
      </div>

      <form class="box gap-4 p-4" @submit.prevent="submit">
        <UFormField label="Name">
          <UInput v-model="draft.name" placeholder="Restore the database" required class="w-full" />
        </UFormField>
        <UFormField label="Note">
          <UTextarea
            v-model="draft.body"
            :rows="14"
            autoresize
            class="w-full"
            :ui="{ base: 'font-mono text-xs' }"
            @paste="onPaste"
          />
        </UFormField>
        <UFormField
          label="Images"
          :help="noR2 ? undefined : 'Paste one into the note, or add it here. Up to 50 MB each.'"
        >
          <div class="flex flex-wrap gap-2">
            <div
              v-for="img in draft.images"
              :key="img.id"
              class="group relative size-24 overflow-hidden rounded-md border border-default bg-sunken"
            >
              <button
                type="button"
                class="grid size-full place-items-center"
                :title="img.name"
                @click="missing.has(img.id) ? retry(img) : (viewing = img)"
              >
                <img
                  v-if="srcs.get(img.id)"
                  :src="srcs.get(img.id)"
                  :alt="img.name"
                  class="size-full object-cover"
                />
                <span
                  v-else-if="missing.has(img.id)"
                  class="p-2 text-center text-[11px] text-muted"
                >
                  Not on this device yet. Click to retry.
                </span>
                <UIcon v-else name="i-ph-circle-notch" class="size-5 animate-spin text-dimmed" />
              </button>
              <UButton
                icon="i-ph-x"
                size="xs"
                color="neutral"
                class="absolute top-1 right-1 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                :aria-label="`Remove ${img.name}`"
                @click="draft.images = draft.images!.filter((i) => i.id !== img.id)"
              />
            </div>
            <button
              v-if="!noR2"
              type="button"
              class="grid size-24 place-items-center rounded-md border border-dashed border-accented text-xs text-muted hover:text-default"
              :disabled="adding"
              @click="picker?.click()"
            >
              <span class="flex flex-col items-center gap-1">
                <UIcon
                  :name="adding ? 'i-ph-circle-notch' : 'i-ph-image-duotone'"
                  class="size-5"
                  :class="adding && 'animate-spin'"
                />
                Add image
              </span>
            </button>
            <button
              v-else
              type="button"
              class="text-xs text-primary underline-offset-2 hover:underline"
              @click="imagesOpen = true"
            >
              Connect R2 to add images
            </button>
          </div>
          <input ref="picker" type="file" accept="image/*" multiple hidden @change="onPick" />
        </UFormField>
        <UButton color="primary" type="submit" label="Save" class="self-end" />
      </form>
    </main>

    <EmptyLogo v-else />

    <UModal
      :open="!!viewing"
      :title="viewing?.name"
      :ui="{ content: 'max-w-5xl' }"
      @update:open="(o) => !o && (viewing = null)"
    >
      <template #body>
        <img
          v-if="viewing && srcs.get(viewing.id)"
          :src="srcs.get(viewing.id)"
          :alt="viewing.name"
          class="mx-auto max-h-[75vh] object-contain"
        />
      </template>
    </UModal>
  </div>
</template>
