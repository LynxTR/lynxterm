import type { Ref } from "vue";

export const isMac = navigator.userAgent.includes("Mac");

export async function copyText(text: string, title = "Copied", description?: string) {
  try {
    await navigator.clipboard.writeText(text);
    useToast().add({ title, description, icon: "i-ph-check" });
  } catch (e) {
    useToast().add({ title: "Could not copy", description: String(e), color: "error" });
  }
}

/** Pointer drag past 6px, not HTML5: Tauri's file drop eats webview drag events on Windows. */
export function pointerDrag(
  e: PointerEvent,
  move: (m: PointerEvent) => void,
  up: (moved: boolean) => void,
) {
  if (e.button !== 0) return;
  let moved = false;
  const onMove = (m: PointerEvent) => {
    if (!moved && Math.hypot(m.clientX - e.clientX, m.clientY - e.clientY) < 6) return;
    moved = true;
    move(m);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener(
    "pointerup",
    () => {
      window.removeEventListener("pointermove", onMove);
      up(moved);
    },
    { once: true },
  );
}

/** Last path part; local paths may use backslashes. */
export const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

/** Error goes to `error` when given (inline message), else a toast. */
export async function withBusy(
  busy: Ref<boolean>,
  fn: () => Promise<unknown>,
  error?: Ref<string>,
) {
  busy.value = true;
  if (error) error.value = "";
  try {
    await fn();
  } catch (e) {
    if (error) error.value = e instanceof Error ? e.message : String(e);
    else useToast().add({ title: String(e), color: "error" });
  } finally {
    busy.value = false;
  }
}
