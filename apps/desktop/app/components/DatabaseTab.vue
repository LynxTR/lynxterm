<script setup lang="ts">
import type { DropdownMenuItem } from "@nuxt/ui";
import type { Tool } from "~/components/ToolRail.vue";
// Explicit (not auto-imported): defineProps resolves only imported types to runtime Object.
import type { DbTab } from "~/composables/useDatabases";

const props = defineProps<{ db: DbTab }>();
const { connect, loadSchema, browse, togglePin } = useDatabases();
const settings = useSettings();

const host = computed(() => hostById(props.db.saved.hostId));
const via = computed(() => (host.value ? `via ${hostName(host.value)}` : "from this machine"));
const title = computed(() => baseName(props.db.saved.database) || databaseName(props.db.saved));

const schemas = computed(() => [...new Set(props.db.schema?.tables.map((t) => t.schema))]);
const schema = ref("");
watch(
  () => props.db.schema,
  (s) => {
    if (!s || schemas.value.includes(schema.value)) return;
    schema.value = schemas.value.includes(s.current) ? s.current : (schemas.value[0] ?? "");
  },
  { immediate: true },
);
const { filter, shown } = useFilter(
  () => (props.db.schema?.tables ?? []).filter((t) => t.schema === schema.value),
  (t) => t.name,
);
const lists = computed(() =>
  [
    { label: "Tables", icon: "i-ph-table", tables: shown.value.filter((t) => !t.view) },
    { label: "Views", icon: "i-ph-eye", tables: shown.value.filter((t) => t.view) },
  ].filter((l) => l.tables.length),
);
const table = computed(() => props.db.schema?.tables.find((t) => t.id === props.db.table));

function pick(id: string) {
  if (props.db.view === "query") browse(props.db, id);
  else props.db.table = id;
}
const menu = (t: Table): DropdownMenuItem[][] => [
  [
    { label: "Browse rows", icon: "i-ph-table", onSelect: () => browse(props.db, t.id) },
    { label: "Show on map", icon: "i-ph-tree-structure", onSelect: () => show("map") },
    { label: "Columns", icon: "i-ph-columns", onSelect: () => show("columns") },
  ],
  [
    {
      label: props.db.saved.pinned.includes(t.id) ? "Unpin" : "Pin",
      icon: "i-ph-push-pin",
      onSelect: () => togglePin(props.db, t.id),
    },
    { label: "Copy name", icon: "i-ph-copy", onSelect: () => copyText(t.name, "Name copied") },
  ],
];

const refreshing = ref(false);
const refresh = () => withBusy(refreshing, () => loadSchema(props.db));

const show = (view: DbTab["view"]) => void (props.db.view = view);
const tools = computed<Tool[]>(() => [
  ...(
    [
      ["query", "Query", "i-ph-table-duotone", "Write SQL, see rows"],
      ["map", "Map", "i-ph-tree-structure-duotone", "How tables point at each other"],
      ["columns", "Columns", "i-ph-columns-duotone", "Columns and indexes of a table"],
    ] as const
  ).map(([id, label, icon, name]) => ({
    label,
    icon,
    name,
    on: props.db.view === id,
    toggle: () => show(id),
  })),
  ...(settings.aiShare
    ? [
        {
          label: "Share",
          icon: "i-ph-eye-duotone",
          name: props.db.shared
            ? "Stop AI apps reading query results"
            : "Let AI apps read the query and its result",
          on: !!props.db.shared,
          apart: true,
          toggle: () => void (props.db.shared = !props.db.shared),
        },
      ]
    : []),
]);
</script>

<template>
  <div class="flex min-h-0">
    <template v-if="db.schema">
      <aside
        aria-label="Tables"
        class="flex w-[252px] shrink-0 flex-col border-r border-default bg-sunken"
      >
        <div class="flex items-center gap-2.5 px-3.5 py-3">
          <EngineLogo :engine="db.saved.engine" class="size-7 rounded-[7px]" />
          <span class="flex min-w-0 flex-col">
            <span class="truncate text-[15px] leading-tight font-semibold" :title="title">{{
              title
            }}</span>
            <span class="truncate t-sub">{{ via }}</span>
          </span>
          <UButton
            icon="i-ph-arrows-clockwise"
            size="xs"
            variant="ghost"
            aria-label="Refresh tables"
            title="Refresh tables"
            class="ml-auto"
            :loading="refreshing"
            :disabled="db.state !== 'open'"
            @click="refresh"
          />
        </div>
        <div class="flex gap-1.5 px-3 pb-2.5">
          <UInput
            v-model="filter"
            icon="i-ph-magnifying-glass"
            placeholder="Filter"
            aria-label="Filter tables"
            size="sm"
            class="min-w-0 flex-1"
          />
          <USelect
            v-if="schemas.length > 1"
            v-model="schema"
            :items="schemas"
            size="sm"
            aria-label="Schema"
            class="max-w-28 font-mono text-xs"
          />
        </div>
        <div class="min-h-0 flex-1 overflow-y-auto border-t border-muted pb-2">
          <template v-for="l in lists" :key="l.label">
            <h3 class="t-label px-3.5 pt-3.5 pb-2">
              {{ l.label }} <span class="ml-1 opacity-70">{{ l.tables.length }}</span>
            </h3>
            <ul>
              <li v-for="t in l.tables" :key="t.id" class="relative">
                <button
                  class="flex h-[30px] w-full items-center gap-2 pr-2.5 pl-3.5 text-left font-mono text-[12.5px] transition-colors"
                  :class="
                    t.id === db.table
                      ? 'bg-row pr-9 text-highlighted shadow-[inset_3px_0_0_var(--ui-primary)]'
                      : 'text-toned hover:bg-row'
                  "
                  :aria-pressed="t.id === db.table"
                  @click="pick(t.id)"
                >
                  <UIcon
                    :name="l.icon"
                    class="size-[15px] shrink-0"
                    :class="t.id === db.table ? 'text-primary' : 'text-dimmed'"
                  />
                  <span class="truncate" :title="t.name">{{ t.name }}</span>
                  <UIcon
                    v-if="db.saved.pinned.includes(t.id)"
                    name="i-ph-push-pin-fill"
                    class="size-3 shrink-0 text-dimmed"
                    role="img"
                    aria-label="Pinned"
                  />
                  <span v-if="t.rows !== null" class="ml-auto shrink-0 text-[11px] text-dimmed">{{
                    shortCount(t.rows)
                  }}</span>
                </button>
                <UDropdownMenu
                  v-if="t.id === db.table"
                  :items="menu(t)"
                  :content="{ align: 'start' }"
                >
                  <UButton
                    icon="i-ph-dots-three-bold"
                    size="xs"
                    variant="ghost"
                    :aria-label="`Menu for ${t.name}`"
                    class="absolute top-px right-1"
                  />
                </UDropdownMenu>
              </li>
            </ul>
          </template>
          <p v-if="!shown.length" class="p-3.5 text-sm text-muted">
            {{ filter ? "No match." : "No tables here." }}
          </p>
        </div>
        <div class="flex items-center gap-2 border-t border-default px-3.5 py-3 text-xs text-muted">
          <UIcon
            :name="db.saved.writes ? 'i-ph-pencil-simple' : 'i-ph-lock-simple-fill'"
            class="size-[13px] text-primary"
          />
          {{ db.saved.writes ? "Writes allowed" : "Read-only session" }}
          <span class="ml-auto truncate font-mono text-[11px] text-dimmed">{{
            db.schema.version
          }}</span>
        </div>
      </aside>

      <main class="flex min-w-0 flex-1 flex-col">
        <div
          v-if="db.state !== 'open'"
          class="flex items-center gap-3 border-b border-default bg-muted px-4 py-2 text-sm"
          role="status"
        >
          <UIcon name="i-ph-plugs-duotone" class="size-[18px] shrink-0 text-primary" />
          <span class="min-w-0 flex-1 truncate">{{
            db.state === "connecting" ? "Connecting..." : db.error || "Connection lost."
          }}</span>
          <UButton
            label="Reconnect"
            size="xs"
            color="primary"
            :loading="db.state === 'connecting'"
            @click="connect(db)"
          />
        </div>
        <!-- v-show: scroll place and picked cell survive a look at the map -->
        <DatabaseQuery v-show="db.view === 'query'" :db="db" class="min-h-0 flex-1" />
        <DatabaseMap v-if="db.view === 'map'" :db="db" class="min-h-0 flex-1" />
        <DatabaseColumns v-else-if="db.view === 'columns'" :table="table" class="min-h-0 flex-1" />
      </main>
      <ToolRail aria-label="Database tools" :tools="tools" />
    </template>

    <main
      v-else
      class="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center"
      role="status"
    >
      <EngineLogo
        :engine="db.saved.engine"
        class="size-11 rounded-[10px]"
        :class="db.state === 'connecting' && 'animate-pulse'"
      />
      <template v-if="db.state === 'connecting'">
        <p class="font-semibold">Connecting to {{ databaseName(db.saved) }}</p>
        <p class="font-mono text-xs text-muted">{{ via }}</p>
      </template>
      <template v-else>
        <p class="font-semibold">Couldn't open {{ databaseName(db.saved) }}</p>
        <p class="max-w-lg text-sm whitespace-pre-wrap text-error">{{ db.error }}</p>
        <UButton label="Try again" color="primary" class="mt-1" @click="connect(db)" />
      </template>
    </main>
  </div>
</template>
