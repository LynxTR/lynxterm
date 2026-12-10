<script setup lang="ts">
const {
  tabs,
  panes,
  current,
  focusedPane,
  activePane,
  split,
  closePane,
  detachPane,
  panel,
  tabDrag,
} = useSessions();

// Flat, key-ordered: pane moving between tabs keeps its DOM node, SSH session lives.
const placed = computed(() =>
  tabs.value
    .flatMap((tab) => tab.panes.map((p, i) => ({ p, tab, i })))
    .sort((a, b) => a.p.key - b.p.key),
);
const settings = useSettings();
const { answerProposal } = useAiShare();
// Proposal belongs to sharing: stopping one drops the other.
const unshare = (p: { shared?: boolean; proposal?: unknown }) => {
  p.shared = false;
  p.proposal = undefined;
};

const tool = (
  id: NonNullable<typeof panel.value>,
  label: string,
  icon: string,
  keys: string[] = [],
) => ({
  label,
  name: label,
  icon,
  keys,
  on: panel.value === id,
  toggle: () => (panel.value = panel.value === id ? null : id),
});
const rail = computed(() => [
  tool("sftp", "SFTP", "i-ph-folder-duotone", ["Shift", "F"]),
  tool("monitor", "Monitor", "i-ph-chart-line-duotone", ["Shift", "M"]),
  tool("snippets", "Snippets", "i-ph-code-duotone", ["Shift", "S"]),
  tool("forwards", "Forward", "i-ph-arrows-left-right"),
  {
    label: "Split",
    name: "Split pane. Drag a tab here to split with another host",
    icon: "i-ph-columns-plus-right-duotone",
    keys: ["D"],
    on: false,
    toggle: () => current.value !== null && split(),
  },
  ...(settings.aiShare
    ? [
        {
          label: "Share",
          name: activePane.value?.shared
            ? "Stop AI apps reading this terminal"
            : "Let AI apps read this terminal",
          icon: "i-ph-eye-duotone",
          keys: [] as string[],
          on: !!activePane.value?.shared,
          toggle: () => {
            const p = activePane.value;
            if (p?.shared) unshare(p);
            else if (p) p.shared = true;
          },
        },
      ]
    : []),
]);
defineShortcuts(
  computed(() =>
    Object.fromEntries(
      rail.value
        .filter((t) => t.keys.length)
        .map((t) => [
          `meta_${t.keys.join("_").toLowerCase()}`,
          { usingInput: true, handler: t.toggle },
        ]),
    ),
  ),
);
watch(
  () => panes.value.filter((p) => p.session !== undefined),
  (open) => open.forEach((p) => detectOs(p.target)),
);
</script>

<template>
  <div class="flex min-h-0 bg-default">
    <!-- v-show keeps background sessions alive -->
    <div data-pane-drop class="relative flex min-w-0 flex-1 overflow-hidden">
      <div
        v-for="{ p, tab, i } in placed"
        v-show="tab.key === current"
        :key="p.key"
        class="relative flex min-w-0 flex-1 animate-fade flex-col overflow-hidden"
        :class="i && 'border-l border-default'"
        :style="{ order: i }"
      >
        <!-- AI-proposed command: shown whole, runs only on Run. Above, not over: prompt stays seen -->
        <div
          v-if="p.proposal && p.shared && settings.aiPropose"
          class="mx-4 mt-3 mr-12 flex animate-enter flex-col gap-2 card p-3"
          role="dialog"
          aria-label="Command suggested by an AI app"
        >
          <div class="flex flex-wrap items-center gap-2 text-sm">
            <UIcon name="i-ph-sparkle-duotone" class="size-4 text-primary" />
            <span class="font-medium">AI app suggests</span>
            <UBadge
              v-for="r in p.proposal.risks"
              :key="r"
              :label="r"
              color="warning"
              variant="soft"
              size="sm"
              icon="i-ph-warning"
            />
          </div>
          <code
            class="max-h-40 overflow-y-auto rounded-md border border-default bg-sunken p-2 font-mono text-xs break-all whitespace-pre-wrap"
            >{{ p.proposal.command }}</code
          >
          <p v-if="p.proposal.reason" class="text-xs text-muted">{{ p.proposal.reason }}</p>
          <p v-if="p.proposal.blind" class="text-xs text-warning">
            No shell integration here: check a prompt is waiting, not a program reading input.
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <UButton
              label="Run"
              icon="i-ph-play"
              size="xs"
              :color="p.proposal.risks.length ? 'warning' : 'primary'"
              @click="answerProposal(p, 'run')"
            />
            <UButton
              label="Edit first"
              icon="i-ph-pencil-simple"
              size="xs"
              variant="outline"
              @click="answerProposal(p, 'edit')"
            />
            <UButton
              label="Dismiss"
              size="xs"
              variant="ghost"
              @click="answerProposal(p, 'dismiss')"
            />
            <UButton
              label="Off for this host"
              size="xs"
              variant="link"
              color="neutral"
              class="ml-auto"
              @click="answerProposal(p, 'off')"
            />
          </div>
        </div>
        <SshTerminal
          :target="p.target"
          :closable="tab.panes.length > 1"
          @state="p.state = $event"
          @session="p.session = $event"
          @term="p.term = markRaw($event)"
          @focus="focusedPane = p.key"
          @close="closePane(tab, p.key)"
        />
        <UTooltip v-if="tab.panes.length > 1" text="Move to its own tab">
          <UButton
            icon="i-ph-arrow-square-out"
            size="xs"
            variant="ghost"
            aria-label="Move this pane to its own tab"
            class="absolute top-3 right-11 z-30"
            @click="detachPane(tab, p.key)"
          />
        </UTooltip>
        <!-- re-keyed on each read: flashes once -->
        <UTooltip v-if="p.shared" text="AI apps can read this terminal. Click to stop.">
          <UButton
            :key="p.readAt"
            icon="i-ph-eye-duotone"
            size="xs"
            variant="ghost"
            color="primary"
            aria-label="Stop AI apps reading this terminal"
            class="lt-read absolute top-3 z-30"
            :class="tab.panes.length > 1 ? 'right-18' : 'right-4'"
            @click="unshare(p)"
          />
        </UTooltip>
      </div>
      <div
        v-if="tabDrag?.merge"
        class="pointer-events-none absolute inset-y-2 right-2 z-40 flex w-1/2 animate-fade items-center justify-center rounded-lg border-2 border-dashed border-primary bg-primary/10 text-sm text-primary"
      >
        Drop to split with this tab
      </div>
    </div>

    <div
      class="flex shrink-0 justify-start overflow-hidden transition-[width] duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)]"
      :style="{ width: panel ? '340px' : '0px' }"
    >
      <Transition
        enter-active-class="transition-opacity duration-150 ease-out"
        enter-from-class="opacity-0"
        leave-active-class="transition-opacity duration-200 ease-in"
        leave-to-class="opacity-0"
        mode="out-in"
      >
        <SftpPanel
          v-if="panel === 'sftp'"
          :session="activePane?.session"
          :target="activePane?.target"
          @close="panel = null"
        />
        <ToolPanel
          v-else-if="panel === 'monitor'"
          title="Monitor"
          :chip="activePane?.target && hostName(activePane.target)"
          @close="panel = null"
        >
          <MonitorCharts v-if="activePane?.target" :target="activePane.target" />
        </ToolPanel>
        <SnippetsPanel v-else-if="panel === 'snippets'" @close="panel = null" />
        <ForwardsPanel
          v-else-if="panel === 'forwards'"
          :target="activePane?.target"
          @close="panel = null"
        />
      </Transition>
    </div>

    <nav
      aria-label="Terminal tools"
      class="flex w-14 shrink-0 flex-col items-center gap-0.5 border-l border-default bg-sunken px-1 py-2"
    >
      <template v-for="t in rail" :key="t.label">
        <USeparator v-if="t.label === 'Split'" class="my-1 w-8" />
        <UTooltip
          :text="t.name"
          :kbds="t.keys.length ? ['Ctrl', ...t.keys] : undefined"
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
  </div>
</template>
