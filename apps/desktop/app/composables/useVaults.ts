import { invoke } from "@tauri-apps/api/core";
import { useLocalStorage } from "@vueuse/core";

export interface VaultInfo {
  id: string;
  name: string;
  url: string | null;
  open: boolean;
}

const vaults = ref<VaultInfo[]>([]);
const open = computed(() => vaults.value.find((v) => v.open));
/** Last opened: app start offers it first. */
const last = useLocalStorage("lynxterm:vault", "");

export const workerHost = (url: string) => url.replace(/^https?:\/\//, "");
export const vaultLabel = (v?: VaultInfo) =>
  v?.name || (v?.url ? workerHost(v.url) : "Local vault");

export const useVaults = () => ({
  vaults,
  open,
  last,
  refresh: async () => {
    vaults.value = await invoke<VaultInfo[]>("vaults_list");
  },
});
