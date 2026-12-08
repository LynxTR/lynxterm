import { invoke } from "@tauri-apps/api/core";

export interface LogSource {
  id?: string;
  hostId: string;
  path: string;
}

const logs = ref<LogSource[]>([]);

export function useLogs() {
  const refresh = async () => {
    logs.value = (await invoke<LogSource[]>("logs_list")).sort((a, b) =>
      a.path.localeCompare(b.path),
    );
  };
  const save = (log: LogSource) =>
    invoke<string>("log_save", { log }).then((id) => refresh().then(() => id));
  const remove = (id: string) => invoke("item_delete", { id }).then(refresh);
  return { logs, refresh, save, remove };
}
