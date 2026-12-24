import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import type { Channel } from "@tauri-apps/api/core";

const mockDatabase = (id: string, engine: Engine, more: Partial<Database>): Database => ({
  id,
  name: "",
  engine,
  hostId: "h3",
  address: "127.0.0.1",
  port: ENGINES[engine].port,
  database: "app_db",
  user: "app_reader",
  hasPassword: true,
  writes: false,
  tls: false,
  cert: "",
  pinned: [],
  ...more,
});
const mockDatabases = [
  mockDatabase("d1", "cockroach", {
    name: "app-prod",
    tls: true,
    pinned: ["public.users", "public.orders", "public.invoices"],
  }),
  mockDatabase("d2", "clickhouse", { name: "events", database: "analytics", hostId: "h2" }),
  mockDatabase("d3", "mysql", { name: "shop-legacy", database: "shop", hostId: "h1" }),
  mockDatabase("d4", "postgres", { name: "local", hostId: "", database: "dev", writes: true }),
  mockDatabase("d5", "sqlite", { database: "~/app/app.db", hostId: "h4", port: 0 }),
];
const mockCatalog = (() => {
  const tables: Record<string, [rows: number, columns: string]> = {
    accounts: [3100, "id int8 pk, owner_id int8 users.id, balance numeric"],
    invoices: [22000, "id int8 pk, order_id int8 orders.id, paid_at timestamptz, pdf_url text"],
    orders: [48000, "id int8 pk, user_id int8 users.id, total numeric, status text"],
    order_items: [131000, "id int8 pk, order_id int8 orders.id, sku text, quantity int4"],
    sessions: [9800, "id uuid pk, user_id int8 users.id, expires_at timestamptz"],
    teams: [640, "id int8 pk, name text, seats int4"],
    users: [
      12000,
      "id int8 pk, email text, name text, plan plan_kind, team_id int8 teams.id, created_at timestamptz",
    ],
  };
  const columns = Object.entries(tables).flatMap(([table, [, list]]) =>
    list.split(", ").map((c) => ({ table, of: c.split(" ") })),
  );
  return {
    version: "CockroachDB CCL v25.4.2 (x86_64-pc-linux-gnu)",
    current: "public",
    tables: [
      ...Object.entries(tables).map(([name, [rows]]) => ["public", name, "t", String(rows)]),
      ["public", "active_users", "v", null],
      ["audit", "changes", "t", "88"],
    ],
    columns: [
      ...columns.map(({ table, of: [name, type, more] }) => [
        "public",
        table,
        name!,
        type!,
        more === "pk" ? "" : "y",
        name === "created_at" ? "now()" : null,
        more === "pk" ? "y" : "",
      ]),
      ["audit", "changes", "id", "uuid", "", "gen_random_uuid()", "y"],
    ],
    links: columns
      .filter(({ of }) => of[2]?.includes("."))
      .map(({ table, of }) => ["public", table, of[0]!, "public", ...of[2]!.split(".")]),
    indexes: [
      ["public", "users", "users_pkey", "CREATE UNIQUE INDEX x ON y USING btree (id ASC)"],
      ["public", "users", "users_email_key", "CREATE UNIQUE INDEX x ON y USING btree (email ASC)"],
      ["public", "users", "users_team_id_idx", "CREATE INDEX x ON y USING btree (team_id ASC)"],
    ],
  };
})();
const mockQueries = () =>
  [
    [9 * 86400, "select plan, count(*) from users group by plan"],
    [3 * 86400, "select * from sessions where expires_at < now()"],
    [86400, "show create table invoices"],
    [3600, "select count(*) from orders where status = 'failed'"],
    [120, "select id, email, plan from users where plan = 'pro'"],
  ].map(([ago, sql]) => `${Date.now() - Number(ago) * 1000}\t${sql}`);
function mockRows(sql: string) {
  const done = { affected: null as number | null, capped: false, ms: 41 };
  if (/^\s*(insert|update|delete)/i.test(sql))
    return { ...done, columns: [], rows: [], affected: 3 };
  const people =
    "ana@acme.com Ana Ruiz,bo@northwind.io,cy@globex.dev Cy Park,dee@initech.co Dee Li,eli@umbrella.org Eli Moss,fay@hooli.com,gus@stark.io Gus Hale,hana@wayne.co Hana Ito,ivo@cyberdyne.ai Ivo Sand,jun@tyrell.com Jun Oda,kit@soylent.co,lea@aperture.io Lea Brandt,max@vandelay.com Max Ortiz,nia@massive.dev Nia Cole";
  return {
    ...done,
    columns: ["id", "email", "name", "plan", "team_id", "created_at"],
    rows: people
      .split(",")
      .map((p, i) => [
        String(1029384756102938401n - BigInt(i * 37)),
        p.split(" ")[0]!,
        p.split(" ").slice(1).join(" ") || null,
        "pro",
        i === 7 ? null : String(7281 - Math.floor(i / 2) * 671),
        `2026-12-${String(24 - i).padStart(2, "0")} 0${i % 10}:14:02+00`,
      ]),
  };
}

export default defineNuxtPlugin(() => {
  if (!import.meta.dev || "__TAURI_INTERNALS__" in window) return;
  mockWindows("main");

  const key = (id: string, name: string, rev: number) => ({
    id,
    name,
    algorithm: "ssh-ed25519",
    fingerprint: "SHA256:Xq4nV7m0cB1yL9r2Kd8sT3wPz6aHf5eJ0uGiN4oQkEw",
    publicKey: `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOq7r2h2Lw ${name}@lynxterm`,
    createdAt: 1772409600,
    origin: "generated",
    rev,
    dirty: rev === 0,
  });
  const host = (
    id: string,
    name: string,
    group: string,
    user: string,
    ip: string,
    os = "",
    tags: string[] = [],
  ) => ({ id, name, group, host: ip, port: 22, user, keyId: "k1", os, tags });
  const shells: ((typed: string) => void)[] = [];
  const shellHost: Record<number, string> = {};
  const tails: number[] = [];
  // ?vault=none: first run (welcome, vault, sync, hosts). ?vault=locked: unlock screen.
  const params = new URLSearchParams(location.search);
  const vault = params.get("vault");
  const firstRun = vault === "none";
  // ?vault=locked has two vaults; Personal is remembered, so picking it opens at once.
  const worker = "https://lynxterm-vault.you.workers.dev";
  const vaults: { id: string; name: string; url: string | null }[] = firstRun
    ? []
    : [{ id: "vault", name: "", url: worker }];
  if (vault === "locked") vaults.push({ id: "vault-ab12", name: "Personal", url: null });
  let openId = vault ? "" : "vault";
  const addVault = (name: string, url: string | null) => {
    openId = vaults.length ? `vault-${Date.now()}` : "vault";
    vaults.push({ id: openId, name, url });
    return openId;
  };
  let signedOut = params.has("signedOut");
  // ?view=services opens that page, ?noUpdate skips the release toast: README screenshots.
  const wanted = params.get("view");
  if (wanted) useView().value = wanted as View;
  type Item = Record<string, unknown>;
  type A = Record<string, any>;
  const images = new Map<string, ArrayBuffer>();
  const upsert = (listKey: string, item: Item, idPrefix: string) => {
    const list = data[listKey] as Item[];
    // JSON copy, like real IPC: nested Vue proxies can't be cloned later.
    const saved = {
      ...(JSON.parse(JSON.stringify(item)) as Item),
      id: item.id || `${idPrefix}${Date.now()}${Math.random()}`,
    };
    const i = list.findIndex((x) => item.id && x.id === item.id);
    if (i >= 0) list[i] = saved;
    else list.push(saved);
    return saved.id;
  };
  // Sample output for README screenshots.
  const canned: Record<string, string> = {
    "docker compose ps": [
      "NAME          STATUS",
      "app-api-1     Up 4 seconds (healthy)",
      "app-redis-1   Up 3 days",
      "app-web-1     Up 3 days",
      "",
    ].join("\r\n"),
    "du -h /backup/*": [
      "702M  /backup/db-2026-12-08.sql.gz",
      "705M  /backup/db-2026-12-09.sql.gz",
      "709M  /backup/db-2026-12-10.sql.gz",
      "",
    ].join("\r\n"),
  };
  const data: Record<string, unknown> = {
    vaults_list: () => vaults.map((v) => ({ ...v, open: v.id === openId })),
    vault_status: ({ id }: { id?: string | null }) => {
      if (!openId && id === "vault-ab12" && !sessionStorage.getItem("mockLocked")) openId = id;
      return openId ? "unlocked" : vaults.length ? "locked" : "none";
    },
    vault_unlock: ({ id }: { id: string }) => void (openId = id),
    vault_create: ({ name }: { name: string }) => ({
      id: addVault(name, null),
      code: "K7Q4-M2XJ-9P3R-T8NV-5WCD-H6LB-Z1YF-A4EG",
    }),
    // Real lock forgets remembered key, then page reloads: comes back locked.
    vault_lock: () => {
      sessionStorage.setItem("mockLocked", "1");
      params.set("vault", "locked");
      history.replaceState(null, "", `?${params}`);
    },
    sync_url: firstRun ? null : worker,
    sync_connect: ({ url }: { url: string }) => {
      data.sync_url = url;
      data.sync_skipped = [];
    },
    vault_join: ({ name, url }: { name: string; url: string }) => {
      data.sync_url = url;
      return addVault(name, url);
    },
    ssh_config_hosts: (
      [
        ["prod-web-01", "10.0.4.21", 22, "deploy", "~/.ssh/deploy"],
        ["db-primary", "10.0.4.30", 22, "root", "~/.ssh/deploy"],
        ["prod-db-01", "10.0.4.31", 2222, "ops", "~/.ssh/deploy"],
        ["staging-worker", "10.0.6.40", 22, "deploy", "~/.ssh/staging"],
        ["github", "github.com", 22, "git", "~/.ssh/id_ed25519"],
      ] as const
    ).map(([name, ip, port, user, identityFile]) => ({ name, host: ip, port, user, identityFile })),
    key_import: ({ name }: { name: string }) =>
      name === "staging" ? Promise.reject("needs a passphrase") : `k-${name}`,
    host_save: ({ host }: { host: Item }) => upsert("hosts_list", host, "h"),
    group_save: ({ group }: { group: Item }) => upsert("groups_list", group, "g"),
    keys_list: firstRun
      ? []
      : [key("k1", "deploy-2026", 1795), key("k2", "staging", 1802), key("k3", "github", 0)],
    keys_scan: ["~/.ssh/id_ed25519", "~/.ssh/id_rsa"],
    key_reveal:
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW\nQyNTUxOQAAACDqu69odi8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==\n-----END OPENSSH PRIVATE KEY-----\n",
    host_password_reveal: "correct-horse-battery",
    key_generate: ({ name }: { name: string }) => {
      const id = `k${Date.now()}`;
      (data.keys_list as Item[]).push(key(id, name, 0));
      return id;
    },
    key_install: ({ id, hostId, useForHost }: A) => {
      const h = (data.hosts_list as Item[]).find((x) => x.id === hostId);
      if (h && useForHost) h.keyId = id;
    },
    hosts_list: firstRun
      ? []
      : [
          host("h1", "api-prod-1", "production", "deploy", "10.0.4.12", "ubuntu", [
            "nginx",
            "node",
          ]),
          host("h2", "api-prod-2", "production", "deploy", "10.0.4.13", "ubuntu", ["nginx"]),
          host("h3", "db-primary", "production", "postgres", "10.0.5.2", "debian", ["postgres"]),
          host("h4", "staging-web", "staging", "deploy", "10.0.6.12", "alpine", ["nginx"]),
          {
            ...host("h5", "staging-db", "staging", "root", "10.0.6.30", "debian"),
            keyId: "",
            savedPassword: true,
          },
        ],
    groups_list: firstRun
      ? []
      : [
          { id: "g1", name: "production", color: "#ff8a8a" },
          { id: "g2", name: "staging", color: "#2dd4bf" },
        ],
    snippets_list: [
      { id: "s1", name: "Tail app logs", command: "docker compose logs -f --tail 100" },
      { id: "s2", name: "Disk usage", command: "df -h" },
    ],
    passwords_list: firstRun
      ? []
      : [
          {
            id: "p1",
            name: "Grafana",
            username: "admin",
            url: "https://grafana.example.com",
            note: "Shared with whoever is on call.",
            hasPassword: true,
          },
          {
            id: "p2",
            name: "Docker Hub",
            username: "deploy-bot",
            url: "hub.docker.com",
            note: "",
            hasPassword: true,
          },
          {
            id: "p3",
            name: "Sentry",
            username: "admin",
            url: "https://sentry.example.com",
            note: "",
          },
        ],
    password_save: ({ password: p }: { password: Item }) =>
      upsert(
        "passwords_list",
        { ...p, hasPassword: !!(p.password || p.hasPassword), password: undefined },
        "p",
      ),
    password_reveal: "Xq4nV7m0cB1yL9r2Kd8sT3wPz6aHf5eJ",
    notes_list: firstRun
      ? []
      : [
          {
            id: "n1",
            name: "Restore the database",
            body: "1. docker compose stop api\n2. pg_restore -d app /backups/latest.dump\n3. docker compose start api",
            images: [{ id: "a".repeat(32), name: "schema.png", mime: "image/png", size: 2048 }],
          },
          {
            id: "n2",
            name: "On-call",
            body: "Pager rotation starts Monday 09:00.\nEscalate to the db team after 30 minutes.",
          },
        ],
    note_save: ({ note }: { note: Item }) => upsert("notes_list", note, "n"),
    note_delete: ({ id }: { id: string }) =>
      (data.item_delete as (a: { id: string }) => void)({ id }),
    // Added ones come back as given; others drawn. ?missing: image not on this device.
    note_image_add: (bytes: Uint8Array) => {
      const id = crypto.randomUUID().replaceAll("-", "");
      images.set(id, bytes.slice().buffer);
      return id;
    },
    note_image: async ({ id }: { id: string }) => {
      if (params.has("missing")) throw "That image isn't on your Worker";
      if (images.has(id)) return images.get(id);
      const canvas = new OffscreenCanvas(640, 400);
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#1d2430";
      ctx.fillRect(0, 0, 640, 400);
      ctx.fillStyle = "#e5a50a";
      ctx.font = "28px monospace";
      ctx.fillText("users -> orders -> items", 40, 200);
      return (await canvas.convertToBlob()).arrayBuffer();
    },
    services_list: [
      {
        id: "sv1",
        name: "Docker",
        description: "Docker Engine from Docker's apt repo",
        checkOnConnect: true,
        checkEvery: 15,
        shared: 'PKGS="docker-ce docker-ce-cli containerd.io"',
        functions: {
          detect: "command -v docker >/dev/null || return 1\ndocker --version",
          install:
            "preflight; [ $? -lt 2 ] || return 2\ncurl -fsSL https://get.docker.com | sudo sh",
          check:
            'systemctl is-active -q docker || { echo "daemon down"; return 2; }\necho "$(docker ps -q | wc -l) containers running"',
          logs: 'if [ -n "$1" ]; then docker logs --tail 200 -f "$1"\nelse journalctl -u docker -n 200 -f; fi',
          uninstall: 'sudo apt-get remove -y $PKGS\necho "Data kept in /var/lib/docker"',
        },
        why: "",
        fixLabel: "",
      },
    ],
    service_save: ({ service }: { service: Item }) => upsert("services_list", service, "sv"),
    item_delete: ({ id }: { id: string }) => {
      for (const list of Object.values(data)) {
        if (!Array.isArray(list)) continue;
        const i = (list as Item[]).findIndex((x) => x?.id === id);
        if (i >= 0) list.splice(i, 1);
      }
    },
    // No sh in a browser: always valid. ?shError shows the error look.
    service_check: ({ script }: { script: string }) =>
      params.has("shError")
        ? `sh: ${script.split("\n").length}: Syntax error: end of file unexpected (expecting "fi")`
        : null,
    service_run: async ({ serviceId, function: fn, auth }: A) => {
      await new Promise((r) => setTimeout(r, 400));
      const builtin = serviceId.startsWith("builtin:") ? serviceId.slice(8) : "";
      if (builtin === "ssh" && fn === "preflight")
        return auth === "publickey"
          ? { code: 1, output: "Password sign-in stops for every user on this server, root too\n" }
          : {
              code: 2,
              output:
                "Sign in with a key first, or this locks you out: switch the host to a key, then try again\n",
            };
      if (fn === "preflight") return { code: 1, output: "Will ask for sudo password\n" };
      if (builtin === "ssh")
        return fn === "detect"
          ? { code: 0, output: "OpenSSH_9.6p1\n" }
          : { code: 1, output: "Password sign-in on\n" };
      if (fn === "detect" && builtin)
        return builtin === "node"
          ? { code: 0, output: "Node.js v22.17.0\nupdate: v26.13.0\n" }
          : builtin === "go"
            ? { code: 0, output: "Go 1.27.3\n" }
            : { code: 1, output: "" };
      if (fn === "detect")
        return serviceId === "sv1"
          ? { code: 0, output: "Docker version 27.3.1\nupdate: 5:27.4.0-1~ubuntu.24.04\n" }
          : { code: 0, output: "1.0.2\n" };
      return serviceId === "sv1"
        ? { code: 0, output: "4 containers running\n" }
        : { code: 1, output: "Running with default limits, not strict\n" };
    },
    service_command: ({ function: fn }: { function: string }) => `sh -c 'mock ${fn}'`,
    mcp_token: ({ renew }: { renew: boolean }) =>
      (renew ? "b7e1" : "3f9a").padEnd(64, "0c5d2e8a91f4"),
    // AI read: what the app would get, before Rust scrubs saved passwords.
    mcp_reply: ({ reply }: { reply: unknown }) => console.info("mcp_reply", reply),
    forwards_list: [
      {
        id: "f1",
        name: "Postgres",
        hostId: "h3",
        localPort: 5432,
        remoteHost: "127.0.0.1",
        remotePort: 5432,
      },
      {
        id: "f2",
        name: "Grafana",
        hostId: "h3",
        localPort: 3001,
        remoteHost: "10.0.5.20",
        remotePort: 3000,
      },
    ],
    forwards_running: ["f1"],
    databases_list: firstRun ? [] : mockDatabases,
    database_save: ({ database: d }: { database: Item }) =>
      upsert(
        "databases_list",
        { ...d, hasPassword: !!(d.password || d.hasPassword), password: undefined },
        "d",
      ),
    db_open: ({ database: d }: { database: Item }) =>
      new Promise((resolve, reject) =>
        setTimeout(() => {
          if (d.address === "10.0.5.9" && !d.cert)
            return reject(`unknown-cert:${"3f9a".repeat(16)}:unknown issuer`);
          if (d.address === "nowhere") return reject("The host can't reach nowhere:26257: refused");
          resolve(1);
        }, 400),
      ),
    db_schema: mockCatalog,
    db_query: ({ sql }: { sql: string }) =>
      new Promise((resolve, reject) =>
        setTimeout(() => {
          if (sql.includes("nope")) reject('column "nope" does not exist (line 2)');
          else if (sql.includes("lost")) reject("Connection lost. The SSH tunnel closed.");
          else resolve(mockRows(sql));
        }, 250),
      ),
    logs_list: [
      { id: "l1", hostId: "h1", path: "/var/log/app/api.log" },
      { id: "l2", hostId: "h2", path: "/var/log/nginx/error.log" },
      { id: "l3", hostId: "h1", path: "api web nginx", kind: "docker", project: "shop" },
      { id: "l4", hostId: "h1", path: "", kind: "swarm", project: "shop" },
    ],
    log_save: ({ log }: { log: Item }) => upsert("logs_list", log, "l"),
    // Backlog over the last 25 minutes, then a few lines a second; errors start after 20 s.
    logs_tail: ({
      onData,
      kind,
      mark,
    }: {
      onData: Channel<ArrayBuffer>;
      kind: string;
      mark: string;
    }) => {
      const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)]!;
      const n = (max: number) => Math.floor(Math.random() * max);
      const ip = () => pick(["81.22.140.7", "10.0.4.1", "91.198.3.44", `10.0.4.${n(255)}`]);
      const started = Date.now();
      const line = (at: number) => {
        const r = Math.random() * 100;
        const msg =
          r < 55
            ? `INFO request completed ${pick(["GET", "GET", "POST", "DELETE"])} ${pick(["/v1/orders", "/v1/cart", `/v1/users/${n(9999)}`])} status=${pick([200, 200, 201, 404])} in ${n(120)}ms`
            : r < 68
              ? `INFO GET /healthz 200 ${n(4)}ms`
              : r < 82
                ? `DEBUG cache miss key=cart:${n(99999)}`
                : r < 90
                  ? `INFO user ${pick(["maria", "ken", "deploy-bot"])} signed in from ${ip()}`
                  : r < 95
                    ? `WARN slow query took ${900 + n(1500)}ms: SELECT * FROM orders WHERE user_id = $1`
                    : r < 98
                      ? `WARN rate limit hit for ${ip()} (${600 + n(200)} req/min)`
                      : r < 99 || at - started < 20_000
                        ? `ERROR payment webhook failed: invalid signature for event ${crypto.randomUUID()}`
                        : "ERROR Unhandled rejection: connect ECONNREFUSED 10.0.5.2:5432\n    at TCPConnectWrap.afterConnect (node:net:1607:16)\n    at Pool.connect (/srv/api/node_modules/pg-pool/index.js:45:11)\n    at OrdersRepo.list (/srv/api/src/orders/repo.ts:22:18)";
        if (kind !== "swarm") return `${new Date(at).toISOString()} ${msg}\n`;
        const task = pick(["shop_web.1@node1", "shop_web.2@node2", "shop_api.1@node3"]);
        return msg
          .split("\n")
          .map((m) => `${new Date(at).toISOString()} ${task}    | ${m}\n`)
          .join("");
      };
      const send = (text: string) =>
        onData.onmessage(new TextEncoder().encode(text).buffer as ArrayBuffer);
      const backlog = Array.from({ length: 400 }, (_, i) => line(started - (400 - i) * 3750));
      setTimeout(() => send(`+0000\n${backlog.join("")}`), 300);
      // Docker: container recreated at 8 s, back at 10 s.
      if (kind === "swarm") send(`\x1e${mark} run\n`);
      if (kind === "docker") {
        send(`\x1e${mark} run\n`);
        setTimeout(() => send(`\x1e${mark} exit 137\n`), 8000);
        setTimeout(() => send(`\x1e${mark} run\n`), 10_000);
      }
      const id = tails.length;
      tails.push(
        window.setInterval(
          () => send(Array.from({ length: 1 + n(3) }, () => line(Date.now())).join("")),
          400,
        ),
      );
      return id;
    },
    logs_stop: ({ id }: { id: number }) => clearInterval(tails[id]),
    known_hosts_list: [
      {
        line: 1,
        hosts: "github.com",
        algorithm: "ssh-ed25519",
        fingerprint: "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU",
      },
      {
        line: 2,
        hosts: "",
        algorithm: "ecdsa-sha2-nistp256",
        fingerprint: "SHA256:p2QAMXNIC1TJYWeIOttrVc98/R1BUFWu3/LiyKgUfQM",
      },
    ],
    history_list: [
      { hostKey: "db:d1", commands: mockQueries() },
      {
        hostKey: "deploy@10.0.4.12:22",
        commands: ["cd /srv/app", "docker compose ps", "docker compose logs -f api", "git pull"],
      },
      { hostKey: "root@203.0.113.7:2222", commands: ["htop", "journalctl -u nginx -f"] },
    ],
    sync_skipped: ["history"],
    vault_erase: ({ password }: { password: string }) => {
      if (password === "wrong") throw "Wrong master password";
    },
    app_restart: () => location.assign(vaults.length > 1 ? "/?vault=locked" : "/?vault=none"),
    "plugin:app|version": "0.1.0",
    latest_release: {
      system: "Linux, x86_64",
      latest: params.has("noUpdate")
        ? null
        : {
            version: "0.2.0",
            url: "https://github.com/LynxTR/lynxterm/releases/tag/v0.2.0",
            download: {
              name: "Lynxterm_0.2.0_amd64.deb",
              url: "https://github.com/LynxTR/lynxterm/releases/download/v0.2.0/Lynxterm_0.2.0_amd64.deb",
              kind: ".deb package",
            },
          },
    },
    sync_pending: [],
    sync_status: {
      devices: Number(params.get("devices") ?? 2),
      newDevices: params.get("newDevices") !== "off",
      // ?images=off: Worker deployed before 2.0, no R2.
      images: params.get("images") !== "off",
    },
    // ?signedOut: master password changed on another device; sync fails until sign-in
    // ("wrong" is wrong password).
    sync_now: () => {
      if (signedOut) throw "Signed out: the master password was changed on another device";
      return false;
    },
    sync_sign_in: ({ password }: { password: string }) => {
      if (password === "wrong") throw "Wrong master password";
      signedOut = false;
    },
    ssh_open: ({
      onData,
      command,
      host,
    }: {
      onData: Channel<ArrayBuffer>;
      command?: string;
      host: string;
    }) => {
      shellHost[shells.length + 1] = host;
      const echo = (text: string) =>
        onData.onmessage(new TextEncoder().encode(text).buffer as ArrayBuffer);
      // Service action: prints, then ends (empty frame), like a real command.
      if (command) {
        const fn = command.split(" ").at(-1)!.replace("'", "");
        setTimeout(() => echo(`Running ${fn}...\r\n`), 100);
        setTimeout(() => echo(`${fn}: done\r\n`), 1200);
        setTimeout(() => onData.onmessage(new ArrayBuffer(0)), 1500);
        return shells.length + 1;
      }
      const osc = (s: string) => `\x1b]${s}\x07`;
      const prompt =
        "\x1b[30;44m \uf07c ~/app \x1b[34;43m\ue0b0\x1b[30m \ue725 main \x1b[0;33m\ue0b0" +
        "\x1b[0m  via \x1b[33m\ue718 v20.16.0\x1b[0m\r\n\x1b[32m\u276f\x1b[0m ";
      const hooked = (end: string) => `${end}${osc("133;A")}${prompt}${osc("133;B")}`;
      let setUp = false;
      let line = "";
      const id = shells.length + 1;
      shells[id] = (typed: string) => {
        if (typed.startsWith(" [ -n")) {
          setUp = true;
          return echo(`${typed}\n${osc("633;Ready;1")}${hooked(osc("133;D"))}`);
        }
        if (typed.startsWith("\x1b[")) return; // xterm answering query below
        // Snippets and AI suggestions write a whole line at once.
        if (typed.length > 1 && /[\r\x15]/.test(typed))
          return void [...typed].forEach((c) => shells[id]!(c));
        if (typed === "\x15") return echo(`\r\x1b[K\x1b[32m\u276f\x1b[0m ${(line = "")}`);
        if (typed === "\x7f") return echo(((line = line.slice(0, -1)), "\b \b"));
        if (typed !== "\r") return echo(((line += typed), typed));
        const cmd = line.trim();
        line = "";
        if (!setUp) return echo(`\r\n${prompt}`);
        if (!cmd) return echo(`\r\n${hooked(osc("133;D"))}`);
        const status = cmd === "false" ? 1 : 0;
        echo(`\r\n${osc("133;C")}${status ? "" : (canned[cmd] ?? `${cmd}: done\r\n`)}`);
        setTimeout(
          () => echo(hooked(`${osc(`133;D;${status}`)}\r\n`)),
          cmd === "sleep" ? 1500 : 40,
        );
      };
      // Some logins ask terminal for cursor position; xterm answers by itself.
      setTimeout(() => echo(`\x1b[6n${prompt}`));
      return id;
    },
    ssh_write: ({ id, data: typed }: { id: number; data: string }) => shells[id]?.(typed),
    ssh_commands: ["git", "docker", "systemctl", "journalctl", "dotnet"],
    sftp_list: ({ id, path }: { id: number; path: string }) => {
      const dir = (name: string) => ({ name, isDir: true, size: 0 });
      const file = (name: string, size: number) => ({ name, isDir: false, size });
      const at = path || "/root";
      if (shellHost[id]?.startsWith("10.0.6.") && at === "/root")
        return {
          path: at,
          entries: [
            dir("backup"),
            dir("scripts"),
            file(".bashrc", 3771),
            file("db-2026-12-10.sql.gz", 743_000_000),
          ],
        };
      return at === "/"
        ? { path: at, entries: ["bin", "etc", "home", "root", "usr", "var"].map(dir) }
        : {
            path: at,
            entries: [
              dir("app"),
              { name: ".bashrc", isDir: false, size: 3771 },
              { name: "backup.tar.gz", isDir: false, size: 3_000_000 },
            ],
          };
    },
    // 2 s of fake progress over 3 MB.
    ...Object.fromEntries(
      ["sftp_download", "sftp_upload", "sftp_copy"].map((cmd) => [
        cmd,
        ({ progress, path }: { progress: Channel<number>; path?: string }) =>
          new Promise((resolve) => {
            let done = 0;
            const t = setInterval(() => {
              done = Math.min(done + 150_000, 3_000_000);
              progress.onmessage(done);
              if (done < 3_000_000) return;
              clearInterval(t);
              resolve(cmd === "sftp_download" ? `~/Downloads/${path?.split("/").pop()}` : null);
            }, 100);
          }),
      ]),
    ),
    metrics: ({ session, hostId, action }: A) => {
      if (session === null && hostId === "h4") return Promise.reject("unreachable");
      const now = Math.floor(Date.now() / 1000);
      const line = (t: number) => {
        const day = Math.sin((t / 86400) * 2 * Math.PI);
        const cpu = Math.round(
          Math.min(100, 25 + 20 * day + Math.random() * 15 + (Math.random() < 0.01 ? 50 : 0)),
        );
        const load = ((cpu / 100) * 4 * (0.8 + Math.random() * 0.4)).toFixed(2);
        const rx = Math.round(400_000 + 1_200_000 * Math.random() * (1 + day));
        const tx = Math.round(rx * (0.15 + Math.random() * 0.2));
        return `${t} ${cpu} ${Math.round(3000 + 900 * day + Math.random() * 200)} 7900 ${62 + Math.floor((t - now + 604800) / 200000)} ${load} 4 ${rx} ${tx}`;
      };
      if (action === "sample") return new Promise((r) => setTimeout(() => r(line(now)), 1000));
      if (action !== "history") return "";
      const lines = ["on"];
      for (let t = now - 604800; t < now; t += 60)
        if (now - t < 86400 * 2 || now - t > 86400 * 2 + 10800) lines.push(line(t));
      return lines.join("\n");
    },
    activity_list: () => {
      const now = Math.floor(Date.now() / 1000);
      return [
        {
          at: now - 86400 * 5,
          kind: "integration",
          title: "Shell integration install failed",
          detail: "The server said (exit 1): permission denied",
          ok: false,
        },
        {
          at: now - 86400 * 3,
          kind: "monitoring",
          title: "Turned on monitoring history",
          detail: "cron job, ~/.lynxterm/metrics",
          ok: true,
        },
        {
          at: now - 86400,
          kind: "key",
          title: "Installed key deploy-2026",
          detail: "added to ~/.ssh/authorized_keys",
          ok: true,
        },
        {
          at: now - 3600,
          kind: "upload",
          title: "Uploaded release.tar.gz",
          detail: "to /srv/app",
          ok: true,
        },
        {
          at: now - 120,
          kind: "snippet",
          title: "Ran snippet Tail app logs",
          detail: "docker compose logs -f --tail 100",
          ok: true,
        },
      ];
    },
  };
  mockIPC(
    (cmd, args) => {
      const value = data[cmd];
      // Copy, like real IPC: same array would hide changes from Vue.
      return typeof value === "function" ? value(args) : structuredClone(value ?? null);
    },
    { shouldMockEvents: true },
  );
});
