<script setup lang="ts">
const { forwards, running, save, remove, start, stop } = useForwards();
const { hosts } = useHosts();

const title = (f: Forward) => f.name || `Port ${f.localPort}`;
const route = (f: Forward) =>
  `localhost:${f.localPort} -> ${maskHost(f.remoteHost)}:${f.remotePort}`;

const { filter, shown } = useFilter(
  () => forwards.value,
  (f) =>
    `${title(f)} ${f.remoteHost} ${f.localPort} ${hostById(f.hostId) ? hostName(hostById(f.hostId)!) : ""}`,
);
const { draft, submit, forget } = useDraft(forwards, save, "Forward saved", remove, (f) => ({
  title: `Delete ${title(f)}?`,
  description: running.value.includes(f.id!)
    ? "Stops the tunnel and removes the forward from your vault on every device."
    : "Removes the forward from your vault on every device.",
  detail: route(f),
}));
const isRunning = computed(() => !!draft.value?.id && running.value.includes(draft.value.id));
const draftHost = computed(() => (draft.value ? hostById(draft.value.hostId) : undefined));
const path = computed(() => {
  const h = draftHost.value;
  const local = `localhost:${draft.value?.localPort}`;
  const [remote, port] = [draft.value?.remoteHost ?? "", draft.value?.remotePort];
  const onHost = /^(127\.|localhost$|::1$)/.test(remote);
  return [
    { icon: "i-ph-laptop-duotone", label: "This machine", at: local, raw: local },
    {
      icon: "i-ph-hard-drives-duotone",
      label: h ? hostName(h) : "No host",
      at: h ? hostLabel(h) : "Pick a host below",
      raw: h ? hostLabel(h, false) : "",
      via: "SSH tunnel",
    },
    {
      icon: "i-ph-plugs-connected-duotone",
      label: onHost ? "On the host itself" : "Reached from the host",
      at: `${maskHost(remote)}:${port}`,
      raw: `${remote}:${port}`,
      via: "TCP",
    },
  ];
});
const saved = computed(() => forwards.value.find((f) => f.id === draft.value?.id));
const edited = computed(
  () => !!saved.value && JSON.stringify(saved.value) !== JSON.stringify(draft.value),
);

function newForward() {
  draft.value = {
    name: "",
    hostId: hosts.value[0]?.id ?? "",
    localPort: 8080,
    remoteHost: "127.0.0.1",
    remotePort: 80,
  };
}

const busy = ref(false);
async function toggle() {
  const id = draft.value!.id!;
  if (isRunning.value) return withBusy(busy, () => stop(id));
  const h = draftHost.value!;
  const password = asksPassword(h) ? await askPassword(`Password for ${hostLabel(h)}`) : "";
  if (password !== null) await withBusy(busy, () => start(id, password));
}
</script>

<template>
  <div class="flex min-h-0">
    <ListColumn
      v-model:filter="filter"
      title="Port forwarding"
      :count="forwards.length"
      :empty="!shown.length"
    >
      <template #actions>
        <UButton
          color="primary"
          icon="i-ph-plus"
          label="New"
          aria-label="New forward"
          size="sm"
          :disabled="!hosts.length"
          @click="newForward"
        />
      </template>
      <ListRow
        v-for="f in shown"
        :key="f.id"
        :title="title(f)"
        :subtitle="route(f)"
        :selected="draft?.id === f.id"
        @select="draft = { ...f }"
      >
        <HostChip :host="hostById(f.hostId)" />
        <UBadge
          :label="running.includes(f.id!) ? 'running' : 'stopped'"
          :variant="running.includes(f.id!) ? 'soft' : 'outline'"
          size="sm"
        />
      </ListRow>
      <template #empty>
        <EmptyState
          icon="i-ph-arrows-left-right"
          :filtered="!!forwards.length"
          title="No forwards yet"
          :text="
            hosts.length
              ? 'Reach a database or dashboard behind a server as if it ran on this machine.'
              : 'Save a host first; forwards run through one.'
          "
        />
      </template>
    </ListColumn>

    <main v-if="draft" :key="draft.id ?? 'new'" class="pane max-w-[760px]">
      <div class="flex flex-wrap items-center gap-3">
        <h2 class="t-heading">{{ draft.id ? title(draft) : "New forward" }}</h2>
        <UBadge
          v-if="draft.id"
          :label="isRunning ? 'running' : 'stopped'"
          :variant="isRunning ? 'soft' : 'outline'"
        />
        <UBadge v-if="isRunning && edited" label="restart to apply" />
        <div v-if="draft.id" class="ml-auto flex flex-wrap gap-2">
          <UButton
            :label="isRunning ? 'Stop' : 'Start'"
            :icon="isRunning ? 'i-ph-square' : 'i-ph-play-duotone'"
            :color="isRunning ? 'neutral' : 'primary'"
            :variant="isRunning ? 'outline' : 'solid'"
            :loading="busy"
            :disabled="!draftHost"
            @click="toggle"
          />
          <UButton label="Delete" variant="ghost" @click="forget" />
        </div>
      </div>

      <div class="@container flex flex-col gap-4 card p-5">
        <RoutePath :path="path" :live="isRunning ? 'Listening' : undefined" />
        <p class="text-center text-xs text-muted">
          Point your client at
          <CopyText :text="`localhost:${draft.localPort}`" what="Local address" class="font-mono"
            >localhost:{{ draft.localPort }}</CopyText
          >. Listens on 127.0.0.1 only.
        </p>
      </div>

      <form class="box gap-4 p-4" @submit.prevent="submit">
        <div class="grid grid-cols-[repeat(auto-fit,minmax(min(220px,100%),1fr))] gap-4">
          <UFormField label="Name" hint="Optional">
            <UInput v-model="draft.name" placeholder="Postgres on db-primary" class="w-full" />
          </UFormField>
          <UFormField label="Host">
            <USelect v-model="draft.hostId" :items="hostItems" class="w-full" />
          </UFormField>
        </div>
        <div class="grid grid-cols-[110px_minmax(0,1fr)_110px] items-end gap-3">
          <UFormField label="Local port">
            <UInput
              v-model.number="draft.localPort"
              type="number"
              min="1"
              max="65535"
              required
              class="w-full font-mono"
            />
          </UFormField>
          <UFormField label="Remote host">
            <UInput v-model="draft.remoteHost" required class="w-full font-mono" />
          </UFormField>
          <UFormField label="Remote port">
            <UInput
              v-model.number="draft.remotePort"
              type="number"
              min="1"
              max="65535"
              required
              class="w-full font-mono"
            />
          </UFormField>
        </div>
        <div class="flex items-center gap-3">
          <span class="text-xs text-dimmed">Edits apply on the next start.</span>
          <UButton color="primary" type="submit" label="Save" class="ml-auto" />
        </div>
      </form>
    </main>

    <EmptyLogo v-else />
  </div>
</template>
