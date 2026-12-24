<script setup lang="ts">
import type { Column, Rows } from "~/composables/sql";

const props = defineProps<{ result: Rows; about: (Column | undefined)[] }>();
const emit = defineEmits<{ whole: [row: number] }>();

const color = computed(() =>
  props.about.map((c) => (c?.key ? "text-orange-300" : c?.to ? "text-info" : "")),
);
/** Copying takes the value, not this. */
const cut = (v: string) => (v.length > 200 ? `${v.slice(0, 200)}...` : v);

function at(e: Event) {
  const td = (e.target as HTMLElement).closest("td");
  const row = (td?.parentElement as HTMLTableRowElement | undefined)?.sectionRowIndex;
  return td && row !== undefined
    ? { td, row, value: props.result.rows[row]![td.cellIndex]! }
    : null;
}
function click(e: Event) {
  const cell = at(e);
  // Dragging over text to select it isn't a click on a cell.
  if (cell && !getSelection()?.toString()) copyText(cell.value ?? "");
}
const STEPS: Record<string, [number, number]> = {
  ArrowUp: [-1, 0],
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
};
function key(e: KeyboardEvent) {
  const cell = at(e);
  if (!cell) return;
  if (e.key === "Enter") return copyText(cell.value ?? "");
  if (e.key === " ") {
    e.preventDefault();
    return emit("whole", cell.row);
  }
  const step = STEPS[e.key];
  if (!step) return;
  e.preventDefault();
  const body = cell.td.closest("tbody")!;
  body.rows[cell.row + step[0]]?.cells[cell.td.cellIndex + step[1]]?.focus();
}
</script>

<template>
  <table class="db-grid">
    <thead>
      <tr>
        <th v-for="(name, i) in result.columns" :key="i" scope="col">
          <span class="flex items-center gap-1.5">
            <UIcon
              v-if="about[i]?.key"
              name="i-ph-key-fill"
              class="size-3 text-primary"
              title="Primary key"
            />
            <UIcon
              v-else-if="about[i]?.to"
              name="i-ph-link-simple"
              class="size-3 text-info"
              :title="`Points to ${about[i]!.to!.table}`"
            />
            {{ name }}
            <span class="ml-auto pl-2 text-[10.5px] font-normal text-dimmed">{{
              about[i]?.type
            }}</span>
          </span>
        </th>
      </tr>
    </thead>
    <tbody @click="click" @dblclick="at($event) && emit('whole', at($event)!.row)" @keydown="key">
      <tr v-for="(row, r) in result.rows" :key="r">
        <td v-for="(v, i) in row" :key="i" :class="color[i]" :tabindex="r || i ? -1 : 0">
          <span v-if="v === null" class="text-dimmed italic">null</span>
          <template v-else>{{ cut(v) }}</template>
        </td>
      </tr>
    </tbody>
  </table>
</template>
