<script setup lang="ts">
const { forwards, running, save, remove, start, stop } = useForwards();
const { hosts } = useHosts();

const hostOf = (f: Forward) => hosts.value.find((h) => h.id === f.hostId);
const title = (f: Forward) => f.name || `Port ${f.localPort}`;
const route = (f: Forward) =>
  `localhost:${f.localPort} -> ${maskHost(f.remoteHost)}:${f.remotePort}`;

const { filter, shown } = useFilter(
  () => forwards.value,
  (f) => `${title(f)} ${f.remoteHost} ${f.localPort} ${hostOf(f) ? hostName(hostOf(f)!) : ""}`,
);
const { draft, submit, forget } = useDraft(forwards, save, "Forward saved", remove, (f) => ({
  title: `Delete ${title(f)}?`,
  description: running.value.includes(f.id!)
    ? "Stops the tunnel and removes the forward from your vault on every device."
    : "Removes the forward from your vault on every device.",
  detail: route(f),
}));
const isRunning = computed(() => !!draft.value?.id && running.value.includes(draft.value.id));
const draftHost = computed(() => (draft.value ? hostOf(draft.value) : undefined));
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

const asking = ref(false);
const password = ref("");
function toggle() {
  const id = draft.value!.id!;
  if (isRunning.value) return withBusy(busy, () => stop(id));
  if (draftHost.value && !asksPassword(draftHost.value)) return withBusy(busy, () => start(id));
  password.value = "";
  asking.value = true;
}
function startWithPassword() {
  asking.value = false;
  const id = draft.value!.id!;
  withBusy(busy, () => start(id, password.value));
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
        <HostChip v-if="hostOf(f)" :label="hostName(hostOf(f)!)" :group="hostOf(f)!.group" />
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
        <div class="flex flex-col @xl:flex-row @xl:items-center">
          <template v-for="(n, i) in path" :key="i">
            <div
              v-if="n.via"
              class="relative grid h-16 shrink-0 place-items-center @xl:h-auto @xl:w-28"
              :class="isRunning ? 'text-primary' : 'text-(--ui-border-accented)'"
            >
              <span
                class="flow-line absolute inset-y-1.5 left-1/2 w-0.5 -translate-x-1/2 @xl:inset-x-1.5 @xl:inset-y-auto @xl:top-1/2 @xl:left-1.5 @xl:h-0.5 @xl:w-auto @xl:translate-x-0 @xl:-translate-y-1/2 @xl:[--dir:to_right]"
                :data-on="isRunning || undefined"
              />
              <UIcon
                name="i-ph-caret-right-fill"
                class="absolute bottom-0 left-1/2 size-3 -translate-x-1/2 rotate-90 @xl:top-1/2 @xl:right-0 @xl:bottom-auto @xl:left-auto @xl:translate-x-0 @xl:-translate-y-1/2 @xl:rotate-0"
              />
              <span
                class="relative flex items-center gap-1 rounded-full border bg-sunken px-2 py-0.5 text-[10px] font-medium"
                :class="isRunning ? 'border-primary/50 text-primary' : 'border-accented text-muted'"
              >
                <UIcon v-if="i === 1" name="i-ph-lock-simple-fill" class="size-3" />
                {{ n.via }}
              </span>
            </div>
            <div
              class="flex min-w-0 items-center gap-3 rounded-lg border bg-default p-3 transition-colors @xl:flex-1 @xl:flex-col @xl:gap-2 @xl:text-center"
              :class="isRunning ? 'border-primary/40' : 'border-accented'"
            >
              <span class="relative grid size-9 shrink-0 place-items-center rounded-md bg-elevated">
                <UIcon
                  :name="n.icon"
                  class="size-5"
                  :class="isRunning ? 'text-primary' : 'text-muted'"
                />
                <span
                  v-if="!i && isRunning"
                  class="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-success ring-2 ring-(--ui-bg)"
                  title="Listening"
                />
              </span>
              <span class="flex min-w-0 flex-col gap-0.5 @xl:items-center">
                <span class="truncate text-[11px] text-dimmed">{{ n.label }}</span>
                <CopyText
                  v-if="n.raw"
                  :text="n.raw"
                  what="Address"
                  class="truncate font-mono text-xs"
                  >{{ n.at }}</CopyText
                >
                <span v-else class="truncate font-mono text-xs text-muted">{{ n.at }}</span>
              </span>
            </div>
          </template>
        </div>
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

    <UModal v-model:open="asking" title="Password for the tunnel's host">
      <template #body>
        <form id="forward-password" @submit.prevent="startWithPassword">
          <UInput v-model="password" type="password" autofocus required class="w-full" />
        </form>
      </template>
      <template #footer>
        <UButton
          color="primary"
          type="submit"
          form="forward-password"
          label="Start"
          icon="i-ph-play-duotone"
        />
      </template>
    </UModal>
  </div>
</template>
