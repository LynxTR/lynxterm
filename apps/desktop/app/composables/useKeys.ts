import { invoke } from "@tauri-apps/api/core";

interface SshKey {
  id: string;
  name: string;
  algorithm: string;
  fingerprint: string;
  publicKey: string;
  createdAt: number; // unix seconds, 0 if unknown
  origin: "generated" | "imported" | "";
  rev: number; // server revision; 0 = never synced
  dirty: boolean;
}

const keys = ref<SshKey[]>([]);

export const keyAlgorithm = (a: string) => a.replace(/^ssh-/, "").toUpperCase();
export const shortFingerprint = (f: string) => f.replace(/^(SHA256:.{4}).*(.{4})$/, "$1…$2");

/** Appends key to host's authorized_keys, logs to host's activity; returns key name. */
export async function installKey(
  id: string,
  opts: { hostId: string; password: string; useForHost: boolean },
) {
  const name = keys.value.find((k) => k.id === id)?.name ?? "";
  const host = hostById(opts.hostId);
  try {
    await invoke("key_install", { id, ...opts });
  } catch (e) {
    if (host)
      logActivity(host, {
        kind: "key",
        title: `Installing key ${name} failed`,
        detail: String(e),
        ok: false,
      });
    throw e;
  }
  logActivity(host!, {
    kind: "key",
    title: `Installed key ${name}`,
    detail: "added to ~/.ssh/authorized_keys",
  });
  await useHosts().refresh();
  return name;
}

export function useKeys() {
  const refresh = async () => {
    keys.value = await invoke<SshKey[]>("keys_list");
  };
  return { keys, refresh };
}
