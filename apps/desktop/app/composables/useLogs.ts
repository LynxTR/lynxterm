export interface LogSource {
  id?: string;
  hostId: string;
  /** File path; docker: container, or services when project set (none: all); journal: unit;
   * swarm: services, short names when project (stack) set (none: all). */
  path: string;
  kind?: "docker" | "swarm" | "journal";
  project?: string;
}

const logs = ref<LogSource[]>([]);

export const useLogs = () => ({ logs, ...vaultList(logs, "log", (l) => l.path) });

/** What Lynxterm runs, as the user would type it. */
export const sourceLine = (s: LogSource) =>
  s.kind === "journal"
    ? `journalctl -u ${s.path}`
    : s.kind === "swarm"
      ? s.project && !s.path
        ? `docker service logs (stack ${s.project})`
        : `docker service logs ${s.path
            .split(" ")
            .map((v) => (!s.project || v.startsWith(`${s.project}_`) ? v : `${s.project}_${v}`))
            .join(" ")}`
      : s.kind !== "docker"
        ? s.path
        : s.project
          ? `docker compose -p ${s.project} logs ${s.path}`.trim()
          : `docker logs ${s.path}`;

export const logTitle = (s: LogSource) =>
  (s.kind === "docker" || s.kind === "swarm") && s.project
    ? `${s.project}: ${s.path || "all services"}`
    : s.kind
      ? s.path
      : baseName(s.path);

/** Typed a command where a path goes: `tail` would only say "No such file". */
export const looksLikeCommand = (path: string) => /\s/.test(path) && /[|>&;]|\$\(/.test(path);
