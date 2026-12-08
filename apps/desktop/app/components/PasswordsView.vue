<script setup lang="ts">
import { invoke } from "@tauri-apps/api/core";

const { passwords, save, remove } = usePasswords();
const { filter, shown } = useFilter(
  () => passwords.value,
  (p) => `${p.name} ${p.username} ${p.url}`,
);
const { draft, submit, forget } = useDraft(passwords, save, "Password saved", remove, (p) => ({
  title: `Delete ${p.name}?`,
  description: "Removes the password from your vault on every device.",
  detail: p.username || p.url,
}));

const visible = ref(false);
const busy = ref(false);
watch(
  () => draft.value?.id,
  () => (visible.value = false),
);

const linkHost = (url: string) => url.replace(/^[a-z]+:\/\//i, "").split("/")[0];
// Open reads saved link in Rust: edited one needs saving first.
const savedUrl = computed(() => passwords.value.find((p) => p.id === draft.value?.id)?.url);
const hasSecret = computed(() => !!draft.value?.password || !!draft.value?.hasPassword);

/** Typed one, else saved one from vault. */
async function secret() {
  const d = draft.value!;
  if (d.password || !d.id || !d.hasPassword) return d.password ?? "";
  return invoke<string>("password_reveal", { id: d.id });
}

function show() {
  if (visible.value) return (visible.value = false);
  withBusy(busy, async () => {
    draft.value!.password = await secret();
    visible.value = true;
  });
}
const copyPassword = () => withBusy(busy, async () => copyText(await secret(), "Password copied"));
const openLink = () => withBusy(busy, () => invoke("password_open", { id: draft.value!.id }));

function generate() {
  draft.value!.password = randomToken();
  visible.value = true;
}
</script>

<template>
  <div class="flex min-h-0">
    <ListColumn
      v-model:filter="filter"
      title="Passwords"
      :count="passwords.length"
      :empty="!shown.length"
    >
      <template #actions>
        <UButton
          color="primary"
          icon="i-ph-plus"
          label="New password"
          size="sm"
          @click="draft = { name: '', username: '', url: '', note: '' }"
        />
      </template>
      <ListRow
        v-for="p in shown"
        :key="p.id"
        :title="p.name"
        :subtitle="p.username"
        :selected="draft?.id === p.id"
        @select="draft = { ...p }"
      >
        <UBadge v-if="p.url" :label="linkHost(p.url)" size="sm" class="font-mono" />
      </ListRow>
      <template #empty>
        <EmptyState
          icon="i-ph-password-duotone"
          :filtered="!!passwords.length"
          title="No passwords yet"
          text="Keep the logins around your servers here: dashboards, registries, databases, router pages. Encrypted like everything else in your vault."
        />
      </template>
    </ListColumn>

    <main v-if="draft" :key="draft.id ?? 'new'" class="pane max-w-[760px]">
      <div class="flex flex-wrap items-center gap-3">
        <h2 class="t-heading">{{ draft.name || "New password" }}</h2>
        <div v-if="draft.id" class="ml-auto flex flex-wrap gap-2">
          <UButton
            icon="i-ph-copy-duotone"
            label="Copy password"
            variant="outline"
            :disabled="!hasSecret"
            :loading="busy"
            @click="copyPassword"
          />
          <UButton icon="i-ph-trash-duotone" label="Delete" variant="ghost" @click="forget" />
        </div>
      </div>

      <form class="box gap-4 p-4" @submit.prevent="submit">
        <UFormField label="Name">
          <UInput v-model="draft.name" placeholder="Grafana" required class="w-full" />
        </UFormField>
        <UFormField label="Username">
          <UInput
            v-model="draft.username"
            autocomplete="off"
            class="w-full"
            :ui="{ base: 'pe-9', trailing: 'pe-1' }"
          >
            <template #trailing>
              <UButton
                v-if="draft.username"
                icon="i-ph-copy-duotone"
                size="xs"
                variant="link"
                aria-label="Copy username"
                @click="copyText(draft.username, 'Username copied')"
              />
            </template>
          </UInput>
        </UFormField>
        <UFormField label="Password">
          <div class="flex gap-2">
            <UInput
              v-model="draft.password"
              :type="visible ? 'text' : 'password'"
              autocomplete="new-password"
              :placeholder="draft.hasPassword ? 'Saved' : undefined"
              class="flex-1"
              :ui="{ base: 'pe-15 font-mono', trailing: 'pe-1' }"
            >
              <template #trailing>
                <UButton
                  v-if="hasSecret"
                  icon="i-ph-copy-duotone"
                  size="xs"
                  variant="link"
                  aria-label="Copy password"
                  @click="copyPassword"
                />
                <UButton
                  v-if="hasSecret"
                  :icon="visible ? 'i-ph-eye-slash-duotone' : 'i-ph-eye-duotone'"
                  size="xs"
                  variant="link"
                  :aria-label="visible ? 'Hide password' : 'Show password'"
                  @click="show"
                />
              </template>
            </UInput>
            <UButton
              icon="i-ph-shuffle-duotone"
              label="Generate"
              variant="outline"
              @click="generate"
            />
          </div>
        </UFormField>
        <UFormField label="Link">
          <div class="flex gap-2">
            <UInput
              v-model="draft.url"
              placeholder="grafana.example.com"
              class="flex-1"
              :ui="{ base: 'font-mono text-xs' }"
            />
            <UButton
              icon="i-ph-arrow-square-out-duotone"
              label="Open"
              variant="outline"
              :disabled="!draft.id || !draft.url || draft.url !== savedUrl"
              @click="openLink"
            />
          </div>
        </UFormField>
        <UFormField label="Note">
          <UTextarea
            v-model="draft.note"
            :rows="3"
            autoresize
            placeholder="What it's for, who else uses it"
            class="w-full"
          />
        </UFormField>
        <UButton color="primary" type="submit" label="Save" class="self-end" />
      </form>

      <p class="hint">
        <UIcon name="i-ph-info-duotone" class="size-[18px]" />
        Passwords stay out of lists. Lynxterm reads one from the vault only when you show or copy
        it.
      </p>
    </main>

    <EmptyLogo v-else />
  </div>
</template>
