export interface LogSource {
  id?: string;
  hostId: string;
  path: string;
}

const logs = ref<LogSource[]>([]);

export const useLogs = () => ({ logs, ...vaultList(logs, "log", (l) => l.path) });
