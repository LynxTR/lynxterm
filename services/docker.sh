# shared: variables and helpers
# name: Docker
# description: Docker Engine and Compose: containers, health, restarts, disk
# why: A stopped, restarting or unhealthy container is usually a service that is down
# One line a container: project name state health restarts exit_code started
containers() {
  ids=$(docker ps -aq) || return
  [ -n "$ids" ] || return 0
  docker inspect -f '{{or (index .Config.Labels "com.docker.compose.project") "-"}} {{.Name}} {{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}} {{.RestartCount}} {{.State.ExitCode}} {{.State.StartedAt}}' $ids |
    sed 's| /| |' | sort
}
# Summary line; exit 1 when a container failed. Exited 0 is a finished job, not a failure.
# Stopped ones keep their last health: ignored.
summary() {
  awk -v disk="$1" -v projects="$2" '
  NF { n++; if ($3 == "running") up++ }
  NF && ($3 == "restarting" || $3 == "dead" || ($3 == "exited" && $6 != 0) || ($3 == "running" && $4 == "unhealthy")) {
    bad = bad (bad ? ", " : "") $2 " " ($3 == "running" && $4 == "unhealthy" ? "unhealthy" : $3 ($3 == "exited" ? " (" $6 ")" : ""))
  }
  NF && $5 > 0 { restarts = restarts (restarts ? ", " : "") $2 " " $5 }
  END {
    printf "%d/%d running in %d compose projects", up, n, projects
    if (bad) printf "; %s", bad
    if (restarts) printf "; restarts: %s", restarts
    printf "; disk %s\n", disk
    if (bad) exit 1
  }'
}
detect() {
command -v docker >/dev/null || return 1
v=$(docker version --format '{{.Server.Version}}' 2>/dev/null) || v=$(docker --version | sed 's/^Docker version \([^,]*\).*/\1/')
c=$(docker compose version --short 2>/dev/null)
echo "Docker $v${c:+, Compose $c}"
}
check() {
docker info >/dev/null 2>&1 || { echo "Can't reach the Docker daemon: it's stopped, or this user isn't in the docker group"; return 2; }
root=$(docker info --format '{{.DockerRootDir}}')
disk=$(df -P / "$root" | awk 'NR > 1 && !seen[$6]++ { printf "%s%s %s used", (NR > 2 ? ", " : ""), $6, $5 }')
full=$(df -P / "$root" | awk 'NR > 1 && $5 + 0 >= 90 { print $6 }')
list=$(containers)
projects=$(printf '%s\n' "$list" | awk 'NF && $1 != "-" { print $1 }' | sort -u | wc -l)
printf '%s\n' "$list" | summary "$disk" "$projects"
bad=$?
printf '%s\n' "$list" | awk 'NF { printf "%s %s %s health=%s restarts=%s exit=%s started=%s\n", $1, $2, $3, $4, $5, $6, $7 }'
[ "$bad" = 0 ] && [ -z "$full" ] || return 1
}
"$@"
