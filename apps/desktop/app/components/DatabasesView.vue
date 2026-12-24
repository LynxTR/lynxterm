<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";
import { formatTimeAgo } from "@vueuse/core";
import type { Stop } from "~/components/RoutePath.vue";

const { databases, save, remove } = useDatabases();
const { tabs, openDatabase } = useSessions();
const { hosts } = useHosts();

const { filter, shown } = useFilter(
  () => databases.value,
  (d) => {
    const h = hostById(d.hostId);
    return `${databaseName(d)} ${d.database} ${ENGINES[d.engine]?.label} ${h ? hostName(h) : ""}`;
  },
);
const { draft, submit, forget } = useDraft(databases, save, "Database saved", remove, (d) => ({
  title: `Delete ${databaseName(d)}?`,
  description:
    "Removes the connection and its query history from your vault on every device. The database itself stays as it is.",
  detail: databaseLabel(d),
}));
const editing = ref(false);
const form = computed(() => editing.value || !draft.value?.id);

const tabOf = (d: Database) => tabs.value.find((t) => t.db?.saved.id === d.id)?.db;
const isOpen = (d: Database) => tabOf(d)?.state === "open";
const host = computed(() => hostById(draft.value?.hostId));
const lite = computed(() => draft.value?.engine === "sqlite");

const live = computed(() => draft.value && tabOf(draft.value));
const path = computed<Stop[]>(() => {
  const d = draft.value!;
  const h = host.value;
  const at = `${maskHost(d.address)}:${d.port}`;
  return [
    { icon: "i-ph-laptop-duotone", label: "This machine", at: "lynxterm", raw: "" },
    ...(d.hostId
      ? [
          {
            icon: "i-ph-hard-drives-duotone",
            label: h ? `Through ${hostName(h)}` : "No host",
            at: h ? hostLabel(h) : "Deleted. Pick another",
            raw: h ? hostLabel(h, false) : "",
            via: "SSH",
          },
        ]
      : []),
    {
      icon: "",
      engine: d.engine,
      label: lite.value ? "Opens" : "Reaches",
      at: lite.value ? baseName(d.database) : at,
      raw: lite.value ? d.database : `${d.address}:${d.port}`,
      via: lite.value ? "sqlite3" : d.tls ? "TCP, TLS" : "TCP",
    },
  ];
});
const routeNote = computed(() => {
  const d = draft.value!;
  if (lite.value)
    return `Runs sqlite3 on ${d.hostId ? "the host" : "this machine"}, where the file is.`;
  if (!d.hostId) return "Connects straight from this machine when the tab opens.";
  return ["mysql", "mariadb"].includes(d.engine)
    ? "A private tunnel opens with the tab and closes with it."
    : "A private tunnel opens with the tab and closes with it. No port opens on this machine.";
});
const details = computed(() => {
  const d = draft.value!;
  return [
    {
      label: lite.value ? "File" : "Database",
      value: d.database || "Server's default",
      mono: !!d.database,
    },
    ...(lite.value
      ? []
      : [
          { label: "User", value: d.user || "None", mono: !!d.user },
          { label: "Password", value: d.hasPassword ? "Saved in vault" : "None" },
          {
            label: "TLS",
            value: !d.tls ? "Off" : d.cert ? "On, certificate trusted by you" : "On, verified",
          },
        ]),
    {
      label: "Mode",
      value: d.writes ? "Reads and writes" : "Read-only",
      icon: d.writes ? "i-ph-pencil-simple" : "i-ph-lock-simple-fill",
    },
    {
      label: "Server",
      value: live.value?.schema?.version ?? "Shows once open",
      mono: !!live.value,
    },
  ];
});
const recent = computed(() =>
  useHistory()
    .queries(draft.value?.id ?? "")
    .slice(0, 5),
);

function newDatabase() {
  editing.value = true;
  tested.value = "";
  failed.value = "";
  draft.value = {
    name: "",
    engine: "postgres",
    hostId: hosts.value[0]?.id ?? "",
    address: "127.0.0.1",
    port: ENGINES.postgres.port,
    database: "",
    user: "",
    password: "",
    writes: false,
    tls: false,
    cert: "",
    pinned: [],
  };
}
function select(d: Database) {
  editing.value = false;
  draft.value = structuredClone(toRaw(d));
}
function edit() {
  tested.value = failed.value = "";
  editing.value = true;
}
function cancel() {
  const saved = databases.value.find((d) => d.id === draft.value?.id) ?? databases.value[0];
  if (saved) select(saved);
  else draft.value = null;
}
async function saveDraft() {
  await submit();
  // Password typed: vault has it now, page forgets it.
  select(databases.value.find((d) => d.id === draft.value!.id)!);
}

const usualPort = (d: Database) => (d.tls && ENGINES[d.engine].tlsPort) || ENGINES[d.engine].port;
/** Port follows engine and TLS until typed by hand. */
function change(to: Partial<Database>) {
  const d = draft.value!;
  const usual = d.port === usualPort(d);
  // Password logins there need TLS.
  if (to.engine) to.tls = to.engine === "cockroach";
  Object.assign(d, to);
  if (usual || !d.port) d.port = usualPort(d);
}
// Select can't hold "".
const DIRECT = "direct";
const reach = computed({
  get: () => draft.value!.hostId || DIRECT,
  set: (v) => (draft.value!.hostId = v === DIRECT ? "" : v),
});
const reachItems = computed(() => [
  { label: "Nothing, straight from this machine", value: DIRECT },
  ...hostItems.value,
]);
const seenBy = computed(() => (host.value ? `as ${hostName(host.value)} sees it` : ""));

const testing = ref(false);
const tested = ref("");
const failed = ref("");
async function test() {
  const d = draft.value!;
  const password = await hostPasswordFor(d);
  if (password === null) return;
  tested.value = "";
  await withBusy(
    testing,
    async () => {
      const id = await openSession(d, password);
      const started = Date.now();
      try {
        const schema = buildSchema(await invoke<Catalog>("db_schema", { id }));
        const n = schema.tables.filter((t) => !t.view).length;
        tested.value = `${schema.version}, ${n} ${n === 1 ? "table" : "tables"}, ${Date.now() - started} ms`;
      } finally {
        invoke("db_close", { id });
      }
    },
    failed,
  );
}
</script>

<template>
  <div class="flex min-h-0">
    <ListColumn
      v-model:filter="filter"
      title="Databases"
      :count="databases.length"
      :empty="!shown.length"
      placeholder="Filter by name, host, engine"
    >
      <template #actions>
        <UButton
          color="primary"
          icon="i-ph-plus"
          label="New"
          aria-label="New database"
          size="sm"
          @click="newDatabase"
        />
      </template>
      <ListRow
        v-for="d in shown"
        :key="d.id"
        :title="databaseName(d)"
        :subtitle="`${ENGINES[d.engine]?.label ?? d.engine}, ${baseName(d.database) || 'default'}`"
        :selected="draft?.id === d.id"
        @select="select(d)"
        @dblclick="openDatabase(d)"
      >
        <template #leading>
          <EngineLogo :engine="d.engine" class="size-[30px] rounded-[7px]" />
        </template>
        <HostChip :host="hostById(d.hostId)" />
        <UBadge v-if="isOpen(d)" label="open" color="success" variant="subtle" size="sm" />
      </ListRow>
      <template #empty>
        <EmptyState
          icon="i-ph-database-duotone"
          :filtered="!!databases.length"
          title="No databases yet"
          text="Browse tables and run SQL on a database behind a server, through its SSH connection."
        />
      </template>
      <template v-if="databases.length" #footer>
        <p class="flex items-center gap-2 border-t border-default px-4 py-2.5 text-xs text-muted">
          <UIcon name="i-ph-mouse-simple-duotone" class="size-4" />
          Click for details, double-click opens a tab
        </p>
      </template>
    </ListColumn>

    <main v-if="draft && !form" :key="draft.id" class="pane max-w-[860px]">
      <div class="flex flex-wrap items-center gap-3.5">
        <EngineLogo :engine="draft.engine" class="size-11 rounded-[10px]" />
        <div class="flex min-w-0 flex-col gap-0.5">
          <span class="flex items-center gap-2">
            <h2 class="t-title truncate">{{ databaseName(draft) }}</h2>
            <HostChip v-if="host?.group" :label="host.group" :group="host.group" />
            <UBadge v-if="isOpen(draft)" label="open" color="success" variant="subtle" size="sm" />
          </span>
          <span class="truncate font-mono text-[13px] text-muted">{{ databaseLabel(draft) }}</span>
        </div>
        <div class="ml-auto flex gap-2">
          <UButton
            color="primary"
            icon="i-ph-database-duotone"
            label="Open"
            :disabled="!!draft.hostId && !host"
            @click="openDatabase(draft)"
          />
          <UDropdownMenu
            :items="[
              { label: 'Edit', icon: 'i-ph-pencil-simple', onSelect: edit },
              { label: 'Delete', icon: 'i-ph-trash', color: 'error', onSelect: forget },
            ]"
            :content="{ align: 'end' }"
          >
            <UButton icon="i-ph-dots-three-bold" variant="outline" aria-label="More" />
          </UDropdownMenu>
        </div>
      </div>

      <div class="@container flex flex-col gap-4 card p-5">
        <RoutePath :path="path" :live="isOpen(draft) ? 'Connected' : undefined" />
        <p class="text-center text-xs text-muted">{{ routeNote }}</p>
      </div>

      <div class="grid grid-cols-[repeat(auto-fit,minmax(min(300px,100%),1fr))] gap-4">
        <section class="card px-5 py-4.5">
          <h3 class="t-label mb-2.5">Details</h3>
          <dl>
            <div
              v-for="d in details"
              :key="d.label"
              class="flex justify-between gap-3 py-[7px] text-sm"
            >
              <dt class="text-muted">{{ d.label }}</dt>
              <dd
                class="flex min-w-0 items-center gap-1.5"
                :class="d.mono && 'font-mono text-[13px]'"
              >
                <UIcon v-if="d.icon" :name="d.icon" class="size-3.5 shrink-0 text-primary" />
                <span class="truncate" :title="d.value">{{ d.value }}</span>
              </dd>
            </div>
          </dl>
        </section>
        <section class="flex flex-col card px-5 py-4.5">
          <div class="mb-1.5 flex items-center">
            <h3 class="t-label">Recent queries</h3>
            <UButton
              v-if="recent.length"
              label="History"
              size="xs"
              variant="ghost"
              class="-my-1 -mr-2 ml-auto"
              @click="openDatabase(draft, { historyOpen: true })"
            />
          </div>
          <ul class="divide-y divide-(--ui-border-muted)">
            <li v-for="q in recent" :key="q.sql">
              <button
                class="flex w-full items-center gap-2.5 py-2 text-left text-toned transition-colors hover:text-highlighted"
                title="Open in the editor"
                @click="openDatabase(draft, { sql: q.sql })"
              >
                <span class="min-w-0 flex-1 truncate font-mono text-xs">{{ q.sql }}</span>
                <span class="shrink-0 text-xs text-dimmed">{{ formatTimeAgo(q.at) }}</span>
              </button>
            </li>
          </ul>
          <p v-if="!recent.length" class="py-2 text-sm text-muted">
            Queries you run here show up, encrypted in your vault.
          </p>
        </section>
      </div>

      <div class="flex flex-wrap items-center gap-2 card px-5 py-4">
        <h3 class="t-label mr-1.5">Pinned tables</h3>
        <UButton
          v-for="id in draft.pinned"
          :key="id"
          :label="id.slice(id.indexOf('.') + 1)"
          :title="id"
          icon="i-ph-table"
          size="xs"
          variant="outline"
          class="rounded-full font-mono"
          @click="openDatabase(draft, { table: id })"
        />
        <span class="ml-auto text-[13px] text-muted">Pin from a table's menu</span>
      </div>
    </main>

    <main v-else-if="draft" key="form" class="pane max-w-[860px]">
      <div class="flex min-h-9.5 items-center gap-3">
        <h2 class="t-heading truncate">
          {{ draft.id ? `Edit ${databaseName(draft)}` : "New database" }}
        </h2>
        <UButton label="Cancel" variant="ghost" class="ml-auto" @click="cancel" />
      </div>

      <section class="card px-5 py-4.5">
        <h3 id="db-engine" class="t-label mb-3">Engine</h3>
        <div
          role="radiogroup"
          aria-labelledby="db-engine"
          class="grid grid-cols-[repeat(auto-fit,minmax(104px,1fr))] gap-2"
        >
          <button
            v-for="(e, id) in ENGINES"
            :key="id"
            type="button"
            role="radio"
            :aria-checked="draft.engine === id"
            class="flex flex-col items-center gap-2 rounded-md border px-1 pt-3 pb-2.5 text-[12.5px] transition-colors"
            :class="
              draft.engine === id
                ? 'border-primary bg-primary/5 text-highlighted'
                : 'border-default bg-default text-toned hover:border-accented'
            "
            @click="change({ engine: id })"
          >
            <EngineLogo :engine="id" class="size-8 rounded-md" />
            {{ e.label }}
          </button>
        </div>
      </section>

      <form class="@container flex flex-col gap-4 card px-5 py-4.5" @submit.prevent="saveDraft">
        <div class="grid gap-4 @lg:grid-cols-2">
          <UFormField label="Name" hint="Optional">
            <UInput v-model="draft.name" placeholder="app-prod" class="w-full" />
          </UFormField>
          <UFormField label="Reach it through">
            <USelect v-model="reach" :items="reachItems" class="w-full" />
          </UFormField>
        </div>
        <UFormField v-if="lite" label="File" :hint="seenBy">
          <UInput
            v-model="draft.database"
            required
            placeholder="~/app/data.db"
            class="w-full font-mono"
          />
        </UFormField>
        <template v-else>
          <div
            class="grid grid-cols-[minmax(0,1fr)_110px] gap-4 @lg:grid-cols-[minmax(0,1fr)_110px_minmax(0,1fr)]"
          >
            <UFormField label="Address" :hint="seenBy">
              <UInput v-model.trim="draft.address" required class="w-full font-mono" />
            </UFormField>
            <UFormField label="Port">
              <UInput
                v-model.number="draft.port"
                type="number"
                min="1"
                max="65535"
                required
                class="w-full font-mono"
              />
            </UFormField>
            <UFormField label="Database" class="@max-lg:col-span-2">
              <UInput v-model.trim="draft.database" class="w-full font-mono" />
            </UFormField>
          </div>
          <div class="grid gap-4 @lg:grid-cols-2">
            <UFormField label="User">
              <UInput v-model.trim="draft.user" autocomplete="off" class="w-full font-mono" />
            </UFormField>
            <UFormField label="Password" hint="Kept in your vault">
              <UInput
                v-model="draft.password"
                type="password"
                autocomplete="new-password"
                :placeholder="draft.hasPassword ? 'Saved. Type to change' : ''"
                class="w-full font-mono"
              />
            </UFormField>
          </div>
        </template>
        <div class="grid gap-4 @lg:grid-cols-2 pt-0.5">
          <UCheckbox
            :model-value="!draft.writes"
            label="Read-only"
            :description="
              lite
                ? 'Opens the file read-only. Turn off to run updates.'
                : 'Guards against slips. For a hard guarantee, use a database user without write rights.'
            "
            @update:model-value="draft.writes = !$event"
          />
          <UCheckbox
            v-if="!lite"
            :model-value="draft.tls"
            label="TLS"
            :description="
              draft.engine === 'cockroach'
                ? 'CockroachDB needs it for passwords. Checks the certificate.'
                : draft.hostId
                  ? 'Checks the certificate. Over SSH the tunnel encrypts already.'
                  : 'Checks the certificate. Without it, anyone on the way can read the data.'
            "
            @update:model-value="change({ tls: !!$event })"
          />
        </div>
        <div class="flex items-center gap-2.5 border-t border-muted pt-3.5">
          <p v-if="failed" class="min-w-0 flex-1 text-[13px] whitespace-pre-wrap text-error">
            {{ failed }}
          </p>
          <p v-else-if="tested" class="flex min-w-0 flex-1 items-center gap-2.5 text-[13px]">
            <UIcon name="i-ph-check-circle-fill" class="size-[18px] shrink-0 text-success" />
            <span class="text-toned">
              Connected{{ host ? ` through ${hostName(host)}` : "" }}.
              <span class="font-mono text-xs text-muted">{{ tested }}</span>
            </span>
          </p>
          <UButton
            label="Test"
            variant="outline"
            class="ml-auto"
            :loading="testing"
            @click="test"
          />
          <UButton color="primary" type="submit" label="Save" />
        </div>
      </form>
    </main>

    <EmptyLogo v-else />
  </div>
</template>
