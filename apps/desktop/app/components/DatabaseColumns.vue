<script setup lang="ts">
import type { Table } from "~/composables/sql";

defineProps<{ table?: Table }>();
</script>

<template>
  <div class="flex flex-col">
    <div class="flex h-11 shrink-0 items-center gap-2.5 border-b border-default px-4">
      <h2 class="t-label">Columns</h2>
      <UBadge v-if="table" :label="table.name" size="sm" class="font-mono" />
    </div>
    <EmptyState
      v-if="!table"
      icon="i-ph-columns-duotone"
      title="No table picked"
      text="Pick one on the left to see its columns and indexes."
      class="m-4"
    />
    <div v-else class="min-h-0 flex-1 overflow-auto">
      <table class="db-grid">
        <thead>
          <tr>
            <th v-for="h in ['Name', 'Type', 'Null', 'Default', 'Points to']" :key="h" scope="col">
              {{ h }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in table.columns" :key="c.name">
            <td>
              <span class="flex items-center gap-2">
                <UIcon
                  :name="c.key ? 'i-ph-key-fill' : c.to ? 'i-ph-link-simple' : 'i-ph-dot-outline'"
                  class="size-3 shrink-0"
                  :class="c.key ? 'text-primary' : c.to ? 'text-info' : 'text-dimmed'"
                />
                <CopyText :text="c.name" what="Name" class="text-default" />
              </span>
            </td>
            <td>{{ c.type }}</td>
            <td>{{ c.nullable ? "yes" : "" }}</td>
            <td :title="c.fallback ?? ''">{{ c.fallback }}</td>
            <td class="text-info">{{ c.to && `${c.to.table}.${c.to.column}` }}</td>
          </tr>
        </tbody>
      </table>
      <section v-if="table.indexes.length" class="px-4 py-5">
        <h3 class="t-label mb-3">Indexes</h3>
        <dl class="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 font-mono text-xs">
          <template v-for="i in table.indexes" :key="i.name">
            <dt class="text-default">{{ i.name }}</dt>
            <dd class="text-muted">{{ i.definition }}</dd>
          </template>
        </dl>
      </section>
    </div>
  </div>
</template>
