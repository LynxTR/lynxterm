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
  await logged(
    hostById(opts.hostId),
    { kind: "key", title: `Installed key ${name}`, detail: "added to ~/.ssh/authorized_keys" },
    `Installing key ${name} failed`,
    () => invoke("key_install", { id, ...opts }),
  );
  await useHosts().refresh();
  return name;
}

export const useKeys = () => ({ keys, ...vaultList(keys, "key") });
