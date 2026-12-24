<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";

const settings = useSettings();
const { running, failed, retry } = useAiShare();
const toast = useToast();

const url = "http://127.0.0.1:7428/mcp";
const token = ref("");
const tokenError = ref("");
async function loadToken(renew = false) {
  try {
    token.value = await invoke<string>("mcp_token", { renew });
    tokenError.value = "";
  } catch (e) {
    tokenError.value = String(e);
  }
}
watch(
  () => settings.aiShare,
  (on) => on && !token.value && loadToken(),
  { immediate: true },
);

const header = computed(() => `Authorization: Bearer ${token.value}`);
const shownHeader = computed(() => `Authorization: Bearer ${token.value.slice(0, 6)}******`);
const claudeLine = (shown: string) =>
  `claude mcp add --scope user --transport http lynxterm ${url} --header "${shown}"`;

async function renew() {
  const ok = await askConfirm({
    title: "Make a new token?",
    description: "Apps set up with the current token stop working until you add them again.",
    label: "New token",
  });
  if (!ok) return;
  await loadToken(true);
  if (!tokenError.value) toast.add({ title: "New token made", icon: "i-ph-check" });
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <h2 class="t-title">AI apps</h2>

    <div class="box gap-4 p-4">
      <USwitch
        v-model="settings.aiShare"
        label="Let AI apps read terminals you share"
        description="Claude Code, Cursor and other apps that speak MCP can read the text of a terminal after you share it with the Share button in the terminal tools. Share a log on the Logs page or a database tab the same way. They can't type into it or run anything, so they guide and you run the commands."
      />
      <template v-if="settings.aiShare">
        <USwitch
          v-model="settings.aiPropose"
          label="Let AI apps suggest commands"
          description="An app can show a command on a terminal you share, with its reason. Nothing runs until you press Run; you can edit it first or dismiss it. Risky ones (rm, stop, kill, DROP, overwriting a file) get a warning. Each suggestion and what you did with it goes to the host's activity."
        />
        <div
          v-if="settings.aiPropose && settings.noProposeHosts.length"
          class="flex flex-wrap items-center gap-1.5 text-sm text-muted"
        >
          Off for
          <UBadge v-for="h in settings.noProposeHosts" :key="h" variant="outline" class="font-mono">
            {{ h }}
            <template #trailing>
              <UButton
                icon="i-ph-x"
                size="xs"
                variant="link"
                color="neutral"
                class="-my-1 -mr-1.5 p-0.5"
                :aria-label="`Allow suggestions on ${h} again`"
                @click="setIn('noProposeHosts', h, false)"
              />
            </template>
          </UBadge>
        </div>
        <UAlert
          v-if="failed || tokenError"
          color="error"
          variant="subtle"
          icon="i-ph-warning-circle-duotone"
          :title="failed || tokenError"
          :actions="[
            {
              label: 'Try again',
              color: 'neutral',
              variant: 'outline',
              onClick: () => retry().then(() => loadToken()),
            },
          ]"
        />
        <p v-else-if="running" class="flex items-center gap-2 text-sm text-muted">
          <span class="size-2 rounded-full bg-success" />
          Listening at 127.0.0.1:7428, on this computer only.
        </p>
      </template>
    </div>

    <div v-if="settings.aiShare && token" class="box">
      <div class="flex flex-wrap items-center gap-3 border-b border-default p-4">
        <div class="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 class="t-section">Connect an app</h3>
          <p class="text-sm text-muted">Click a line to copy it. Each one holds your token.</p>
        </div>
        <UButton
          label="New token"
          icon="i-ph-arrows-clockwise"
          size="sm"
          variant="outline"
          @click="renew"
        />
      </div>
      <dl class="grid grid-cols-[110px_1fr] gap-x-4 gap-y-3 p-4 text-[13px]">
        <dt class="text-dimmed">Claude Code</dt>
        <dd class="min-w-0">
          <CopyText :text="claudeLine(header)" what="Command" class="font-mono text-xs break-all">
            {{ claudeLine(shownHeader) }}
          </CopyText>
        </dd>
        <dt class="text-dimmed">Other apps</dt>
        <dd class="flex min-w-0 flex-col gap-1.5">
          <span class="text-muted">Add a server of type HTTP with this address and header.</span>
          <CopyText :text="url" what="Address" class="font-mono text-xs break-all" />
          <CopyText :text="header" what="Header" class="font-mono text-xs break-all">
            {{ shownHeader }}
          </CopyText>
        </dd>
      </dl>
    </div>

    <div class="box gap-2 p-4">
      <h3 class="t-section">What leaves this device</h3>
      <ul class="flex list-disc flex-col gap-1 pl-5 text-sm text-muted">
        <li>
          Only terminals and logs you share, and the service results Lynxterm has for those
          terminals' hosts, when an app asks. It goes to that app and the AI model it uses. A shared
          terminal includes what's already on screen and in its scrollback.
        </li>
        <li>
          Private keys, common API tokens and your saved passwords show as [redacted]. Anything else
          on screen goes as is.
        </li>
        <li>
          Passwords, notes and keys in your vault are never sent. Host names and log paths are, so
          the AI knows what it's reading.
        </li>
        <li>Sharing ends when you close the terminal, open another log, lock the vault or quit.</li>
      </ul>
    </div>
  </div>
</template>
