import { invoke } from "@tauri-apps/api/core";

// Master password kept here, memory only, so sync doesn't ask again; finish() drops it.
const firstRun = ref(false);
let password = "";

export const WORKER_REPO = "https://github.com/LynxTR/lynxterm/tree/main/apps/vault-worker";
export const DEPLOY_URL = `https://deploy.workers.cloudflare.com/?url=${WORKER_REPO}`;
export const WORKER_CODE =
  "https://github.com/LynxTR/lynxterm/blob/main/apps/vault-worker/src/index.ts";
export const R2_DASHBOARD = "https://dash.cloudflare.com/?to=/:account/r2/overview";
/** Keep in step with apps/vault-worker/wrangler.jsonc. */
export const R2_LINE = '"r2_buckets": [{ "binding": "BLOBS", "bucket_name": "lynxterm-blobs" }],';

/** Only sites open_external allows (onboarding.rs). */
export const openExternal = (url: string) =>
  invoke("open_external", { url }).catch(() => window.open(url, "_blank"));

/** 24 random bytes, base64url: enrolment tokens and generated passwords. */
export function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export const useOnboarding = () => ({
  firstRun,
  start(pw: string) {
    password = pw;
    firstRun.value = true;
  },
  password: () => password,
  finish() {
    password = "";
    firstRun.value = false;
  },
});
