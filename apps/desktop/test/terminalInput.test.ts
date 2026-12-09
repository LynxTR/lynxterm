import { expect, test } from "vite-plus/test";
import { lineKind, moveHead, shellKey } from "../app/composables/terminalInput";

test("setup waits out login questions, types only at a prompt", () => {
  // Forced password change on a new Hetzner server
  expect(lineKind("Current password: ")).toBe("asking");
  expect(lineKind("New password: ")).toBe("asking");
  expect(lineKind("Retype new password: ")).toBe("asking");
  expect(lineKind("[sudo] password for lynx: ")).toBe("asking");
  expect(lineKind("Enter passphrase for key '/root/.ssh/id_ed25519': ")).toBe("asking");
  expect(lineKind("Are you sure you want to continue connecting (yes/no)? ")).toBe("asking");

  expect(lineKind("root@ubuntu-4gb-hel1-1:~# ")).toBe("prompt");
  expect(lineKind("lynx@box:~/src$ ")).toBe("prompt");
  expect(lineKind("~/src on main ❯ ")).toBe("prompt");

  expect(lineKind("Select a project: 1) web 2) api ")).toBe("unsure");
  expect(lineKind("➜  src git:(main) ✗ ")).toBe("unsure");
});

test("word, letter and line-end moves for keyboard selection", () => {
  const line = "ls -la /var/log";
  expect(moveHead(line, 15, "ArrowLeft", true)).toBe(7);
  expect(moveHead(line, 7, "ArrowLeft", true)).toBe(3);
  expect(moveHead(line, 0, "ArrowRight", true)).toBe(2);
  expect(moveHead(line, 2, "ArrowRight", true)).toBe(6);
  expect(moveHead(line, 0, "ArrowLeft", false)).toBe(0);
  expect(moveHead(line, 15, "ArrowRight", false)).toBe(15);
  expect(moveHead(line, 4, "ArrowRight", false)).toBe(5);
  expect(moveHead(line, 9, "Home", false)).toBe(0);
  expect(moveHead(line, 0, "End", false)).toBe(15);
});

const press = (
  key: string,
  mods: Partial<Record<"ctrl" | "alt" | "meta" | "shift", boolean>> = {},
) =>
  shellKey({
    key,
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    metaKey: !!mods.meta,
    shiftKey: !!mods.shift,
  });

test("text-field shortcuts become shell keys; others pass through", () => {
  expect(press("Backspace", { ctrl: true })).toBe("\x17");
  expect(press("ArrowLeft", { ctrl: true })).toBe("\x1bb");
  expect(press("ArrowRight", { meta: true })).toBe("\x05");
  // plain keys, Shift (selection) and extra modifiers stay the terminal's
  expect(press("Backspace")).toBeUndefined();
  expect(press("ArrowLeft", { ctrl: true, shift: true })).toBeUndefined();
  expect(press("ArrowLeft", { ctrl: true, alt: true })).toBeUndefined();
});
