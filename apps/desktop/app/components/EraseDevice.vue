<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";

// Wrong master password changes nothing. Other vaults on device: only open one goes.
const { vaults, open: openVault } = useVaults();
const others = computed(() => vaults.value.length > 1);
const open = ref(false);
const password = ref("");
const error = ref("");
const busy = ref(false);

function ask() {
  password.value = "";
  error.value = "";
  open.value = true;
}

async function erase() {
  busy.value = true;
  error.value = "";
  try {
    await invoke("vault_erase", { password: password.value });
  } catch (e) {
    error.value = String(e);
    busy.value = false;
    return;
  }
  // Settings and layout live in webview storage, outside vault: go with last vault only.
  try {
    if (!others.value) localStorage.clear();
  } catch {}
  // Restart ends sessions and tunnels opened with old vault.
  await invoke("app_restart").catch(() => location.reload());
}
</script>

<template>
  <div class="flex max-w-3xl flex-col gap-3 rounded-[10px] border border-error/30 bg-sunken p-4">
    <div class="flex flex-wrap items-center gap-3">
      <div class="flex min-w-60 flex-1 flex-col gap-1">
        <span class="font-medium">{{
          others ? "Remove this vault from this device" : "Erase this device"
        }}</span>
        <span v-if="others" class="text-sm text-muted">
          Removes this vault's hosts, keys, passwords, notes and history from this computer. Your
          other vaults stay.
        </span>
        <span v-else class="text-sm text-muted">
          Removes your hosts, keys, snippets, history and settings from this computer and starts
          Lynxterm over at first run.
        </span>
      </div>
      <UButton
        :label="others ? 'Remove this vault...' : 'Erase this device...'"
        color="error"
        variant="outline"
        @click="ask"
      />
    </div>
  </div>

  <UModal v-model:open="open" :title="others ? 'Remove this vault?' : 'Erase this device?'">
    <template #body>
      <form id="erase-form" class="flex flex-col gap-4" @submit.prevent="erase">
        <ul class="flex list-disc flex-col gap-1.5 pl-5 text-sm text-toned">
          <li>
            The vault on this computer is deleted, with every host, key, password, note and log.
          </li>
          <li>The key remembered in your system keyring is removed.</li>
          <li v-if="openVault?.url">
            Your Cloudflare Worker keeps its encrypted copy. Join it again later with your master
            password.
          </li>
          <li v-else class="text-error">
            This vault doesn't sync, so no copy is left anywhere. This can't be undone.
          </li>
          <li>Servers keep the history files Lynxterm saved on them.</li>
          <li v-if="others">Your other vaults and settings stay on this computer.</li>
        </ul>
        <UFormField label="Master password" :error="error || undefined">
          <UInput v-model="password" type="password" required autofocus class="w-full" />
        </UFormField>
      </form>
    </template>
    <template #footer>
      <UButton label="Cancel" variant="ghost" @click="open = false" />
      <UButton
        type="submit"
        form="erase-form"
        :label="others ? 'Remove vault' : 'Erase and start over'"
        color="error"
        :loading="busy"
        :disabled="!password"
      />
    </template>
  </UModal>
</template>
