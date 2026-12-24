<script setup lang="ts">
defineProps<{ title: string }>();
const emit = defineEmits<{ close: [password: string | null] }>();
const password = ref("");
</script>

<template>
  <UModal :title="title">
    <template #body>
      <form id="ask-password" @submit.prevent="emit('close', password)">
        <UInput
          v-model="password"
          type="password"
          autofocus
          required
          aria-label="Password"
          class="w-full"
        />
      </form>
    </template>
    <template #footer>
      <UButton label="Cancel" variant="ghost" @click="emit('close', null)" />
      <UButton color="primary" type="submit" form="ask-password" label="Connect" />
    </template>
  </UModal>
</template>
