<script setup lang="ts">
const props = defineProps<{ engine: Engine }>();
const logo = computed(() => ENGINES[props.engine]);
</script>

<template>
  <span
    class="grid shrink-0 place-items-center"
    :style="{ backgroundColor: logo?.bg, color: logo?.dark ? '#1a1200' : '#fff' }"
    role="img"
    :aria-label="logo?.label ?? engine"
  >
    <Icon v-if="logo" :name="logo.icon" :customize="false" class="size-[58%]" />
  </span>
</template>
