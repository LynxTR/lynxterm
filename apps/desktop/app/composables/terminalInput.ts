// Setup typed only at shell prompt. Login may still ask (Hetzner forced password change,
// sudo, profile passphrase): setup line would become answer.
const ASKING = /password|passphrase|yes\/no|'yes'|^(Enter|Allow) /i;
const PROMPT = /[$#%>❯│⟫»▶λ→] $/;

export const lineKind = (line: string) =>
  ASKING.test(line) ? "asking" : PROMPT.test(line) ? "prompt" : "unsure";

export function moveHead(text: string, head: number, key: string, word: boolean) {
  if (key === "Home") return 0;
  if (key === "End") return text.length;
  const left = key === "ArrowLeft";
  if (!word) return Math.min(Math.max(head + (left ? -1 : 1), 0), text.length);
  let i = head;
  const space = (j: number) => /\s/.test(text[j] ?? "");
  if (left) {
    while (i > 0 && space(i - 1)) i--;
    while (i > 0 && !space(i - 1)) i--;
  } else {
    while (i < text.length && space(i)) i++;
    while (i < text.length && !space(i)) i++;
  }
  return i;
}

const KEYS: Record<string, string> = {
  "ctrl+Backspace": "\x17",
  "ctrl+Delete": "\x1bd",
  "ctrl+ArrowLeft": "\x1bb",
  "ctrl+ArrowRight": "\x1bf",
  "alt+ArrowLeft": "\x1bb",
  "alt+ArrowRight": "\x1bf",
  "alt+Backspace": "\x17",
  "meta+ArrowLeft": "\x01",
  "meta+ArrowRight": "\x05",
  "meta+Backspace": "\x15",
};

type Pressed = Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey" | "shiftKey">;

// Exactly one of ctrl/alt/meta: Shift or a second modifier never matches.
export const shellKey = (e: Pressed) =>
  KEYS[
    [e.ctrlKey && "ctrl", e.altKey && "alt", e.metaKey && "meta", e.shiftKey && "shift", e.key]
      .filter(Boolean)
      .join("+")
  ];
