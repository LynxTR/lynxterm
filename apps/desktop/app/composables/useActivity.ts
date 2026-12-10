import { invoke } from "@tauri-apps/api/core";

export type Activity = {
  at: number; // unix seconds
  kind: "snippet" | "key" | "upload" | "download" | "monitoring" | "integration" | "service" | "ai";
  title: string;
  detail?: string;
  ok?: boolean;
};

export const activityVersion = ref(0);

/** Never throws: missed log line must not break action. */
export function logActivity(
  target: { user: string; host: string; port: number },
  entry: Omit<Activity, "at">,
) {
  return invoke("activity_log", {
    hostKey: hostKey(target),
    entry: { at: Math.floor(Date.now() / 1000), detail: "", ok: true, ...entry },
  })
    .then(() => activityVersion.value++)
    .catch(() => {});
}

/** Logs `entry` when fn succeeds, `failed` with the error when it throws, then rethrows. */
export async function logged<T>(
  target: { user: string; host: string; port: number } | undefined,
  entry: Omit<Activity, "at">,
  failed: string,
  fn: () => Promise<T>,
) {
  try {
    const out = await fn();
    if (target) logActivity(target, entry);
    return out;
  } catch (e) {
    if (target)
      logActivity(target, { kind: entry.kind, title: failed, detail: String(e), ok: false });
    throw e;
  }
}
