<script lang="ts">
export type Stop = {
  icon: string;
  engine?: Engine;
  label: string;
  at: string;
  /** Unmasked, for copying. */
  raw: string;
  /** How the line before this stop travels. */
  via?: string;
};
</script>

<script setup lang="ts">
/** `live`: what the green dot means; none, and still lines, when not running. */
defineProps<{ path: Stop[]; live?: string }>();
</script>

<template>
  <div class="flex flex-col @xl:flex-row @xl:items-center">
    <template v-for="(n, i) in path" :key="i">
      <div
        v-if="n.via"
        class="relative grid h-16 shrink-0 place-items-center @xl:h-auto @xl:w-28"
        :class="live ? 'text-primary' : 'text-(--ui-border-accented)'"
      >
        <span
          class="flow-line absolute inset-y-1.5 left-1/2 w-0.5 -translate-x-1/2 @xl:inset-x-1.5 @xl:inset-y-auto @xl:top-1/2 @xl:left-1.5 @xl:h-0.5 @xl:w-auto @xl:translate-x-0 @xl:-translate-y-1/2 @xl:[--dir:to_right]"
          :data-on="!!live || undefined"
        />
        <UIcon
          name="i-ph-caret-right-fill"
          class="absolute bottom-0 left-1/2 size-3 -translate-x-1/2 rotate-90 @xl:top-1/2 @xl:right-0 @xl:bottom-auto @xl:left-auto @xl:translate-x-0 @xl:-translate-y-1/2 @xl:rotate-0"
        />
        <span
          class="relative flex items-center gap-1 rounded-full border bg-sunken px-2 py-0.5 text-[10px] font-medium"
          :class="live ? 'border-primary/50 text-primary' : 'border-accented text-muted'"
        >
          <UIcon v-if="n.via.startsWith('SSH')" name="i-ph-lock-simple-fill" class="size-3" />
          {{ n.via }}
        </span>
      </div>
      <div
        class="flex min-w-0 items-center gap-3 rounded-lg border bg-default p-3 transition-colors @xl:flex-1 @xl:flex-col @xl:gap-2 @xl:text-center"
        :class="live ? 'border-primary/40' : 'border-accented'"
      >
        <EngineLogo v-if="n.engine" :engine="n.engine" class="size-9 rounded-md" />
        <span
          v-else
          class="relative grid size-9 shrink-0 place-items-center rounded-md bg-elevated"
        >
          <UIcon :name="n.icon" class="size-5" :class="live ? 'text-primary' : 'text-muted'" />
          <span
            v-if="!i && live"
            class="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-success ring-2 ring-(--ui-bg)"
            :title="live"
          />
        </span>
        <span class="flex max-w-full min-w-0 flex-col gap-0.5 @xl:items-center">
          <span class="truncate text-[11px] text-dimmed">{{ n.label }}</span>
          <CopyText v-if="n.raw" :text="n.raw" what="Address" class="truncate font-mono text-xs">{{
            n.at
          }}</CopyText>
          <span v-else class="truncate font-mono text-xs text-muted">{{ n.at }}</span>
        </span>
      </div>
    </template>
  </div>
</template>
