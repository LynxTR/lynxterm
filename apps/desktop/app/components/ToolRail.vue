<script lang="ts">
export type Tool = {
  label: string;
  name: string;
  icon: string;
  keys?: string[];
  on: boolean;
  /** Line above. */
  apart?: boolean;
  toggle: () => unknown;
};
</script>

<script setup lang="ts">
defineProps<{ tools: Tool[] }>();
</script>

<template>
  <nav
    class="flex w-14 shrink-0 flex-col items-center gap-0.5 border-l border-default bg-sunken px-1 py-2"
  >
    <template v-for="t in tools" :key="t.label">
      <USeparator v-if="t.apart" class="my-1 w-8" />
      <UTooltip
        :text="t.name"
        :kbds="t.keys?.length ? ['Ctrl', ...t.keys] : undefined"
        :content="{ side: 'left' }"
      >
        <button
          class="flex h-13 w-12 flex-col items-center justify-center gap-0.5 rounded-md text-[10px] transition-colors"
          :class="
            t.on ? 'bg-accented text-primary' : 'text-muted hover:bg-elevated hover:text-default'
          "
          :aria-label="t.name"
          :aria-pressed="t.on"
          @click="t.toggle"
        >
          <UIcon :name="t.icon" class="size-[18px]" />
          {{ t.label }}
        </button>
      </UTooltip>
    </template>
  </nav>
</template>
