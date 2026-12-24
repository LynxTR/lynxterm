<script setup lang="ts">
import { createReusableTemplate } from "@vueuse/core";
import type { DbTab } from "~/composables/useDatabases";

const props = defineProps<{ db: DbTab }>();
const { browse } = useDatabases();
// Two layouts, one card.
const [DefineCard, Card] = createReusableTemplate<{ t: Table; most: number }>();

const tables = computed(() => props.db.schema?.tables.filter((t) => t.columns.length) ?? []);
const byId = computed(() => new Map(tables.value.map((t) => [t.id, t])));
const label = (t: Table) => (t.schema === props.db.schema?.current ? t.name : t.id);
const aims = (t: Table) => new Set(t.columns.flatMap((c) => c.to?.table ?? []));
/** Table id to ids it points to and is pointed at by. */
const near = computed(() => {
  const all = new Map(tables.value.map((t) => [t.id, aims(t)]));
  for (const t of tables.value) for (const to of aims(t)) all.get(to)?.add(t.id);
  return all;
});
/** Picked table, else the best connected. */
const center = computed(
  () =>
    byId.value.get(props.db.table) ??
    tables.value.toSorted((a, b) => near.value.get(b.id)!.size - near.value.get(a.id)!.size)[0],
);
const sides = computed(() => {
  const c = center.value;
  if (!c) return { left: [], right: [] };
  return {
    left: tables.value.filter((t) => t !== c && aims(t).has(c.id)),
    right: [...aims(c)].filter((id) => id !== c.id).flatMap((id) => byId.value.get(id) ?? []),
  };
});

const all = ref(false);
const over = ref("");
// Many tables around it: center would start out of sight.
const middle = useTemplateRef<HTMLElement>("middle");
watch(
  [center, all],
  () => nextTick(() => middle.value?.scrollIntoView({ block: "center", inline: "nearest" })),
  { immediate: true },
);
const faded = (t: Table) =>
  all.value && !!over.value && over.value !== t.id && !near.value.get(over.value)?.has(t.id);

const joins = (t: Table, c: Column) => {
  const mid = center.value;
  if (all.value || !mid) return false;
  if (t === mid) return !!c.to || sides.value.left.some((l) => aimsAt(l, t, c));
  return c.to?.table === mid.id || aimsAt(mid, t, c);
};
const aimsAt = (from: Table, to: Table, c: Column) =>
  from.columns.some((x) => x.to?.table === to.id && x.to.column === c.name);

/** Keys and joins first in line when there's no room, order kept. */
function some(t: Table, most: number) {
  const main = (c: Column) => c.key || !!c.to || joins(t, c);
  const room = Math.max(0, most - t.columns.filter(main).length);
  let plain = 0;
  return t.columns.filter((c) => main(c) || plain++ < room);
}

// Click moves cards: wait, or a double-click's second half lands on another one.
let wait: ReturnType<typeof setTimeout>;
function click(e: MouseEvent, t: Table) {
  clearTimeout(wait);
  if (e.detail > 1) return void browse(props.db, t.id);
  const go = () => {
    props.db.table = t.id;
    all.value = false;
    over.value = "";
  };
  if (e.detail) wait = setTimeout(go, 220);
  else go(); // Keyboard
}
</script>

<template>
  <div class="flex flex-col">
    <DefineCard v-slot="{ t, most }">
      <button
        class="block w-[220px] overflow-hidden rounded-[10px] border bg-sunken text-left text-default transition"
        :class="[
          t === center && !all
            ? 'border-primary/60 ring ring-primary/30'
            : 'border-default hover:border-accented',
          faded(t) && 'opacity-30',
        ]"
        @click="click($event, t)"
        @mouseenter="over = t.id"
        @mouseleave="over = ''"
      >
        <span
          class="flex h-9 items-center gap-2 border-b border-default px-3 text-[13.5px] font-semibold"
          :class="t === center && !all && 'bg-primary/5'"
        >
          <UIcon
            :name="t.view ? 'i-ph-eye' : 'i-ph-table'"
            class="size-[15px] shrink-0"
            :class="t === center && !all ? 'text-primary' : 'text-dimmed'"
          />
          <span class="truncate" :title="t.id">{{ label(t) }}</span>
          <span v-if="t.rows !== null" class="ml-auto text-[11px] font-normal text-dimmed">{{
            shortCount(t.rows)
          }}</span>
        </span>
        <span class="block py-1">
          <span
            v-for="c in some(t, most)"
            :key="c.name"
            class="flex h-[26px] items-center gap-2 px-3 font-mono text-xs"
            :class="joins(t, c) ? 'bg-info/7 text-default' : 'text-toned'"
          >
            <span class="grid size-3 shrink-0 place-items-center">
              <UIcon v-if="c.key" name="i-ph-key-fill" class="size-3 text-primary" />
              <UIcon v-else-if="c.to" name="i-ph-link-simple" class="size-3 text-info" />
            </span>
            <span class="truncate">{{ c.name }}</span>
            <span class="ml-auto max-w-[55%] shrink-0 truncate pl-1 text-[11px] text-dimmed">{{
              c.to ? `${byId.get(c.to.table)?.name ?? c.to.table}.${c.to.column}` : c.type
            }}</span>
          </span>
          <span
            v-if="t.columns.length > some(t, most).length"
            class="block px-3 py-1 pl-8 text-[11px] text-dimmed"
          >
            {{ t.columns.length - some(t, most).length }} more
          </span>
        </span>
      </button>
    </DefineCard>

    <div class="flex h-11 shrink-0 items-center gap-2.5 border-b border-default pr-3 pl-4">
      <h2 class="t-label">Map</h2>
      <UBadge
        v-if="center"
        :label="all ? `${tables.length} tables` : `around ${center.name}`"
        size="sm"
        class="font-mono"
      />
      <UFieldGroup size="xs" class="ml-auto">
        <UButton
          v-for="[label, on] in [
            ['Around a table', false],
            ['All tables', true],
          ] as const"
          :key="label"
          :label="label"
          :variant="all === on ? 'soft' : 'outline'"
          :aria-pressed="all === on"
          @click="all = on"
        />
      </UFieldGroup>
    </div>

    <EmptyState
      v-if="!center"
      icon="i-ph-tree-structure-duotone"
      title="No tables here"
      text="Nothing to map yet."
      class="m-4"
    />
    <div
      v-else-if="all"
      class="flex min-h-0 flex-1 flex-wrap content-start items-start gap-4 overflow-auto p-6"
    >
      <Card v-for="t in tables" :key="t.id" :t="t" :most="0" />
    </div>
    <div v-else class="min-h-0 flex-1 overflow-auto">
      <div class="flex min-h-full w-max min-w-full items-center justify-center px-8 py-16">
        <div v-if="sides.left.length" class="relative">
          <p class="absolute bottom-full pb-1 text-[13px] whitespace-nowrap text-muted">
            Points to {{ center.name }}
          </p>
          <div v-for="(t, i) in sides.left" :key="t.id" class="relative py-3 pr-13 text-primary">
            <Card :t="t" :most="5" />
            <span
              class="flow-line absolute top-1/2 right-0 h-0.5 w-13 [--dir:to_right]"
              data-on
              aria-hidden="true"
            />
            <span
              v-if="sides.left.length > 1"
              class="flow-line absolute right-0 w-0.5"
              :class="[
                i ? 'top-0' : 'top-1/2',
                i < sides.left.length - 1 ? 'bottom-0' : 'bottom-1/2',
              ]"
              aria-hidden="true"
            />
          </div>
        </div>
        <div
          ref="middle"
          class="relative text-primary"
          :class="[sides.left.length && 'pl-13', sides.right.length && 'pr-13']"
        >
          <template v-if="sides.left.length">
            <span
              class="flow-line absolute top-1/2 left-0 h-0.5 w-11 [--dir:to_right]"
              data-on
              aria-hidden="true"
            />
            <UIcon
              name="i-ph-caret-right-fill"
              class="absolute top-1/2 left-10 size-3 -translate-y-[5px]"
            />
          </template>
          <Card :key="center.id" :t="center" :most="12" class="animate-fade" />
          <span
            v-if="sides.right.length"
            class="flow-line absolute top-1/2 right-0 h-0.5 w-13 [--dir:to_right]"
            data-on
            aria-hidden="true"
          />
          <p
            v-if="!sides.left.length && !sides.right.length"
            class="absolute top-full w-[220px] pt-4 text-[12.5px] text-muted"
          >
            No foreign keys to or from this table.
          </p>
        </div>
        <div v-if="sides.right.length" class="relative">
          <p class="absolute bottom-full left-13 pb-1 text-[13px] whitespace-nowrap text-muted">
            {{ center.name }} points to
          </p>
          <div v-for="(t, i) in sides.right" :key="t.id" class="relative py-3 pl-13 text-primary">
            <Card :t="t" :most="5" />
            <span
              class="flow-line absolute top-1/2 left-0 h-0.5 w-11 [--dir:to_right]"
              data-on
              aria-hidden="true"
            />
            <UIcon
              name="i-ph-caret-right-fill"
              class="absolute top-1/2 left-10 size-3 -translate-y-[5px]"
            />
            <span
              v-if="sides.right.length > 1"
              class="flow-line absolute left-0 w-0.5"
              :class="[
                i ? 'top-0' : 'top-1/2',
                i < sides.right.length - 1 ? 'bottom-0' : 'bottom-1/2',
              ]"
              aria-hidden="true"
            />
          </div>
        </div>
      </div>
    </div>
    <p
      v-if="center"
      class="shrink-0 border-t border-default bg-sunken px-4 py-2.5 text-[12.5px] text-muted"
    >
      Click a table to center it. Double-click opens its rows in Query.
    </p>
  </div>
</template>
