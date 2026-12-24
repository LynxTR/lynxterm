<script setup lang="ts">
import { formatTimeAgo } from "@vueuse/core";
import type { DbTab } from "~/composables/useDatabases";

const props = defineProps<{ db: DbTab }>();
const { run, setSql } = useDatabases();

const editor = useTemplateRef<HTMLElement>("editor");
const area = () => editor.value?.querySelector("textarea");
onMounted(() => area()?.focus());

/** Selected part, else everything. */
function go() {
  const a = area();
  const picked = a ? a.value.slice(a.selectionStart, a.selectionEnd) : "";
  run(props.db, picked.trim() ? picked : props.db.sql);
}

const host = computed(() => hostById(props.db.saved.hostId));
const result = computed(() => props.db.result);
const about = computed(() =>
  describeColumns(props.db.ran, result.value?.columns ?? [], props.db.schema),
);
const counted = computed(() => {
  const n = result.value?.rows.length ?? 0;
  return result.value?.capped ? `first ${n} rows` : `${n} ${n === 1 ? "row" : "rows"}`;
});
const done = computed(() => {
  const n = result.value?.affected;
  return n ? `Done. ${n} ${n === 1 ? "row" : "rows"} changed.` : "Done. No rows came back.";
});

const history = computed(() =>
  props.db.historyOpen && props.db.saved.id ? useHistory().queries(props.db.saved.id) : [],
);
const { filter, shown } = useFilter(
  () => history.value,
  (q) => q.sql,
);
function reuse(sql: string) {
  props.db.historyOpen = false;
  setSql(props.db, sql);
  nextTick(() => area()?.focus());
}

const whole = ref<number>();
</script>

<template>
  <div class="flex flex-col">
    <section aria-label="Query" class="flex max-h-[45%] shrink-0 flex-col border-b border-default">
      <div class="flex h-11 shrink-0 items-center gap-2.5 border-b border-muted pr-3 pl-4">
        <h2 class="t-label">Query</h2>
        <HostChip v-if="host?.group" :label="host.group" :group="host.group" />
        <!-- re-keyed on each read: flashes once -->
        <UTooltip v-if="db.shared" text="AI apps can read the query and its result. Click to stop.">
          <UButton
            :key="db.readAt"
            icon="i-ph-eye-duotone"
            size="xs"
            variant="ghost"
            color="primary"
            aria-label="Stop AI apps reading this query"
            class="lt-read"
            @click="db.shared = false"
          />
        </UTooltip>
        <div class="ml-auto flex items-center gap-1">
          <UButton
            label="Format"
            icon="i-ph-brackets-curly"
            size="xs"
            variant="ghost"
            class="text-[13px]"
            :disabled="!db.sql.trim()"
            @click="db.sql = formatSql(db.sql)"
          />
          <UPopover v-model:open="db.historyOpen" :content="{ align: 'end' }">
            <UButton
              label="History"
              icon="i-ph-clock-counter-clockwise"
              size="xs"
              variant="ghost"
              class="text-[13px]"
            />
            <template #content>
              <div class="flex max-h-[420px] w-[460px] flex-col">
                <div class="p-2">
                  <UInput
                    v-model="filter"
                    icon="i-ph-magnifying-glass"
                    placeholder="Filter"
                    aria-label="Filter history"
                    size="sm"
                    autofocus
                    class="w-full"
                  />
                </div>
                <ul class="min-h-0 overflow-y-auto border-t border-default">
                  <li v-for="q in shown" :key="q.sql" class="border-b border-muted last:border-b-0">
                    <button
                      class="flex w-full items-baseline gap-3 px-3 py-2 text-left transition-colors hover:bg-elevated"
                      @click="reuse(q.sql)"
                    >
                      <span class="line-clamp-2 min-w-0 flex-1 font-mono text-xs text-toned">{{
                        q.sql
                      }}</span>
                      <span class="shrink-0 text-xs text-dimmed">{{ formatTimeAgo(q.at) }}</span>
                    </button>
                  </li>
                </ul>
                <p v-if="!shown.length" class="p-3 text-sm text-muted">
                  {{ filter ? "No match." : "Queries you run show up here." }}
                </p>
              </div>
            </template>
          </UPopover>
          <UButton
            label="Run"
            icon="i-ph-play-fill"
            color="primary"
            size="xs"
            title="Runs the selected text, or everything"
            class="ml-1 text-[13px]"
            :loading="db.running"
            :disabled="db.state !== 'open' || !db.sql.trim()"
            @click="go"
          >
            <template #trailing> <UKbd value="meta" /><UKbd value="Enter" /> </template>
          </UButton>
        </div>
      </div>
      <div
        ref="editor"
        class="min-h-0 cursor-text overflow-y-auto bg-sunken py-3 font-mono text-[13px]/[22px] [&_.border-l-2]:border-transparent! [&_.border-l-2]:bg-transparent!"
        @click.self="area()?.focus()"
      >
        <CodeArea
          v-model="db.sql"
          :from="1"
          :mark="() => ''"
          :highlight="highlightSql"
          placeholder="Pick a table on the left, or write SQL here"
          aria-label="SQL"
          autocapitalize="off"
          autocomplete="off"
          class="min-h-[88px]"
          @keydown.ctrl.enter.prevent="go"
          @keydown.meta.enter.prevent="go"
        />
      </div>
    </section>

    <section aria-label="Results" class="flex min-h-0 flex-1 flex-col">
      <div
        v-if="result?.columns.length"
        class="flex h-10 shrink-0 items-center gap-2.5 border-b border-default pr-3 pl-4"
      >
        <h2 class="t-label">Results</h2>
        <UBadge :label="counted" size="sm" class="font-mono" />
        <UBadge :label="`${result.ms} ms`" size="sm" class="font-mono" />
        <div class="ml-auto flex gap-1">
          <UButton
            label="Copy CSV"
            icon="i-ph-copy"
            size="xs"
            variant="ghost"
            @click="copyText(toCsv(result), 'CSV copied')"
          />
          <UButton
            label="Copy JSON"
            icon="i-ph-copy"
            size="xs"
            variant="ghost"
            @click="copyText(toJson(result), 'JSON copied')"
          />
        </div>
      </div>

      <div v-if="db.failed" class="p-4" role="alert">
        <p
          class="rounded-md border border-error/30 bg-error/5 px-3.5 py-3 font-mono text-xs/5 whitespace-pre-wrap text-error"
        >
          {{ db.failed }}
        </p>
      </div>
      <template v-else-if="result?.columns.length">
        <div
          class="min-h-0 flex-1 overflow-auto transition-opacity"
          :class="db.running && 'opacity-50'"
        >
          <ResultGrid :result="result" :about="about" @whole="whole = $event" />
        </div>
        <div
          class="flex h-9 shrink-0 items-center gap-3 border-t border-default bg-sunken px-4 text-[12.5px] text-muted"
        >
          <span class="ml-auto shrink-0">
            {{
              result.capped
                ? "More rows exist. Add your own limit or where."
                : "Click a cell to copy, double-click a row to see it whole"
            }}
          </span>
        </div>
      </template>
      <div v-else class="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
        <UIcon
          :name="result ? 'i-ph-check-circle-duotone' : 'i-ph-table-duotone'"
          class="size-8"
          :class="result ? 'text-success' : 'text-dimmed'"
        />
        <p class="text-sm text-muted">{{ result ? done : "Rows show up here." }}</p>
      </div>
    </section>

    <UModal
      :open="whole !== undefined"
      :title="`Row ${(whole ?? 0) + 1}`"
      :ui="{ content: 'max-w-2xl' }"
      @update:open="whole = undefined"
    >
      <template #body>
        <dl v-if="result && whole !== undefined" class="flex flex-col gap-3.5">
          <div v-for="(name, i) in result.columns" :key="i">
            <dt class="mb-1 flex items-center gap-2 font-mono text-xs text-muted">
              {{ name }} <span class="text-dimmed">{{ about[i]?.type }}</span>
            </dt>
            <dd class="font-mono text-[13px] break-all whitespace-pre-wrap">
              <span v-if="result.rows[whole]?.[i] == null" class="text-dimmed italic">null</span>
              <CopyText v-else :text="result.rows[whole]![i]!" :what="name" />
            </dd>
          </div>
        </dl>
      </template>
    </UModal>
  </div>
</template>
