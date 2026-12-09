<script setup lang="ts">
import type { SavedHost } from "~/composables/useHosts";

defineProps<{ label?: string; group?: string; host?: SavedHost }>();
</script>

<template>
  <UBadge
    v-if="host || label !== undefined"
    :label="host ? hostName(host) : label"
    size="sm"
    class="font-mono"
  >
    <template #leading>
      <span
        class="size-1.5 shrink-0 rounded-full"
        :style="{
          backgroundColor: groupColor(host ? host.group : group) || 'var(--ui-border-accented)',
        }"
      />
    </template>
  </UBadge>
</template>
