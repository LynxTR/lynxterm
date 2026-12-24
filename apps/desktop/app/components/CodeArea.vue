<script setup lang="ts">
// Transparent textarea over colored copy, one grid cell: cell as wide as longest line, outer
// box scrolls both.
defineOptions({ inheritAttrs: false });
defineProps<{
  from: number;
  mark: (n: number) => unknown;
  placeholder?: string;
  indent?: boolean;
  /** Text to safe HTML. Shell when not given. */
  highlight?: (code: string) => string;
}>();
const code = defineModel<string>({ default: "" });
const lines = (text: string) => text.split("\n").length;
</script>

<template>
  <div class="flex">
    <span class="code-gutter">
      <span v-for="i in lines(code)" :key="i" class="block" :class="mark(from + i - 1)">{{
        from + i - 1
      }}</span>
    </span>
    <div
      class="min-w-0 flex-1 overflow-x-auto border-l-2 border-primary/30 [scrollbar-width:thin] focus-within:border-primary focus-within:bg-muted"
    >
      <div class="grid w-max min-w-full pe-3" :class="indent ? 'pl-6' : 'pl-2'">
        <pre
          aria-hidden="true"
          class="m-0 whitespace-pre text-highlighted [font:inherit] [grid-area:1/1]"
          v-html="(highlight ?? highlightSh)(code)"
        />
        <!-- Text transparent: colored copy under it shows; caret and selection stay -->
        <textarea
          v-model="code"
          v-bind="$attrs"
          :placeholder
          :rows="lines(code || placeholder || '')"
          wrap="off"
          spellcheck="false"
          class="w-full resize-none overflow-hidden bg-transparent p-0 whitespace-pre text-transparent caret-[var(--ui-text-highlighted)] outline-none [grid-area:1/1] selection:bg-primary/25 placeholder:text-dimmed placeholder:italic"
        />
      </div>
    </div>
  </div>
</template>
