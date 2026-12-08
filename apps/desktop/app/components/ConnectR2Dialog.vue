<script setup lang="ts">
const { images, imagesOpen: open, refreshStatus } = useSync();
const checking = ref(false);
const check = () => withBusy(checking, refreshStatus);

watch(open, (o) => o && refreshStatus());
</script>

<template>
  <UModal v-model:open="open" :title="images ? 'Images are on' : 'Connect R2 to add images'">
    <template #body>
      <p v-if="images" class="text-sm text-toned">
        Your Worker keeps note images in R2, sealed with your vault key, so all your devices get
        them.
      </p>
      <div v-else class="flex flex-col gap-4 text-sm text-toned">
        <p>
          Notes keep their images in an R2 bucket on your Cloudflare account. Your Worker doesn't
          have one yet, so text notes sync and images wait.
        </p>
        <ol class="flex list-decimal flex-col gap-1.5 pl-5">
          <li>
            On Cloudflare, open R2 and turn it on. It's free up to 10 GB; Cloudflare may ask for a
            card.
          </li>
          <li>
            Create a bucket named
            <span class="font-mono text-highlighted">lynxterm-blobs</span>.
          </li>
          <li>
            In the GitHub repo the Deploy button made for you, replace
            <span class="font-mono text-highlighted">src/index.ts</span> with
            <button
              type="button"
              class="text-primary underline-offset-2 hover:underline"
              @click="openExternal(WORKER_CODE)"
            >
              the latest one</button
            >, and add this line to <span class="font-mono text-highlighted">wrangler.jsonc</span>,
            next to <span class="font-mono">d1_databases</span>:
            <CopyText
              :text="R2_LINE"
              what="wrangler.jsonc line"
              class="mt-1.5 block rounded-md bg-sunken px-2.5 py-2 font-mono text-[11px] break-all"
            />
          </li>
          <li>Commit. Cloudflare deploys it in a minute or two, then check again here.</li>
        </ol>
      </div>
    </template>
    <template #footer>
      <UButton v-if="images" color="primary" label="Done" @click="open = false" />
      <template v-else>
        <UButton label="Not now" variant="ghost" @click="open = false" />
        <UButton label="Check again" variant="outline" :loading="checking" @click="check" />
        <UButton
          color="primary"
          label="Open Cloudflare"
          trailing-icon="i-ph-arrow-square-out"
          @click="openExternal(R2_DASHBOARD)"
        />
      </template>
    </template>
  </UModal>
</template>
