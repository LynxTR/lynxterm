import { invoke } from "@tauri-apps/api/core";

const byHost = reactive(new Map<string, string[]>());
const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

async function load() {
  // Loaded even when off so Settings can show and purge earlier history.
  byHost.clear();
  const items = await invoke<{ hostKey: string; commands: string[] }[]>("history_list");
  for (const { hostKey, commands } of items) {
    // Sync conflict can leave two items per host: merge.
    byHost.set(hostKey, [...(byHost.get(hostKey) ?? []), ...commands]);
  }
}

function record(hostKey: string, command: string) {
  // Leading space skips history, like bash HISTCONTROL=ignorespace.
  if (!useSettings().history || command.startsWith(" ") || command.includes("\n")) return;
  command = command.trimEnd();
  if (command) push(hostKey, command, (c) => c === command);
}

function push(hostKey: string, command: string, same: (c: string) => boolean) {
  const list = (byHost.get(hostKey) ?? []).filter((c) => !same(c));
  list.push(command);
  byHost.set(hostKey, list.slice(-500));
  clearTimeout(saveTimers.get(hostKey));
  saveTimers.set(
    hostKey,
    setTimeout(() => invoke("history_save", { hostKey, commands: byHost.get(hostKey) }), 3000),
  );
}

/** Queries live beside commands, under `db:<id>`, each as `<unix ms>\t<sql>`. */
export const queryOf = (entry: string) => entry.slice(entry.indexOf("\t") + 1);

function recordQuery(id: string, sql: string) {
  sql = sql.trim();
  // Pasted dumps stay out of the vault.
  if (!useSettings().history || sql.length > 10_000) return;
  push(`db:${id}`, `${Date.now()}\t${sql}`, (c) => queryOf(c) === sql);
}

/** Newest first. */
const queries = (id: string) =>
  (byHost.get(`db:${id}`) ?? [])
    .toReversed()
    .map((c) => ({ at: new Date(Number.parseInt(c, 10)), sql: queryOf(c) }));

function suggest(hostKey: string, line: string, commands: string[]) {
  if (line.trim().length < 2) return [];
  const fits = (c: string) => c.startsWith(line) && c !== line;
  const history = (useSettings().history && byHost.get(hostKey)) || [];
  const snippets = useSnippets()
    .snippets.value.map((s) => s.command)
    .filter((c) => !c.includes("\n"));
  const path = line.includes(" ") ? [] : commands.filter(fits).sort((a, b) => a.length - b.length);
  const all = [...history.toReversed().filter(fits), ...snippets.filter(fits), ...path];
  return [...new Set(all)].slice(0, 6);
}

async function purge(hostKey?: string) {
  for (const key of hostKey ? [hostKey] : [...byHost.keys()]) {
    clearTimeout(saveTimers.get(key)); // pending save would restore it
    byHost.delete(key);
  }
  await invoke("history_clear", { hostKey });
}

const usedOn = (command: string) =>
  [...byHost.values()].filter((list) => list.includes(command.trimEnd())).length;

export const useHistory = () => ({
  byHost,
  load,
  record,
  recordQuery,
  queries,
  suggest,
  purge,
  usedOn,
});
