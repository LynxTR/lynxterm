import { expect, test } from "vite-plus/test";
import {
  browseSql,
  buildSchema,
  describeColumns,
  formatSql,
  highlightSql,
  toCsv,
  toJson,
  wipes,
} from "../app/composables/sql";

const schema = buildSchema({
  version: "CockroachDB CCL v25.4.2 (x86_64)",
  current: "public",
  tables: [
    ["public", "users", "t", "12000"],
    ["public", "teams", "t", null],
    ["audit", "Order", "t", "1"],
    ["public", "active", "v", "0"],
  ],
  columns: [
    ["public", "users", "id", "int8", "", null, "y"],
    ["public", "users", "team_id", "int8", "y", null, ""],
    ["public", "teams", "id", "int8", "", null, "y"],
  ],
  links: [["public", "users", "team_id", "public", "teams", "id"]],
  indexes: [
    ["public", "users", "u_pk", "CREATE UNIQUE INDEX u_pk ON public.users USING btree (id ASC)"],
    ["public", "users", "u_tags", "CREATE INDEX u_tags ON public.users USING gin (tags)"],
  ],
});
const table = (id: string) => schema.tables.find((t) => t.id === id)!;

test("schema from catalog rows", () => {
  expect(schema.version).toBe("v25.4.2");
  expect(table("public.users").rows).toBe(12000);
  expect(table("public.teams").rows).toBe(null);
  expect(table("public.active").view).toBe(true);
  expect(table("public.users").columns[1]!.to).toEqual({ table: "public.teams", column: "id" });
  expect(table("public.users").indexes.map((i) => i.definition)).toEqual([
    "unique (id ASC)",
    "gin (tags)",
  ]);
});

test("names always quoted", () => {
  const users = table("public.users");
  expect(browseSql("postgres", users, "public")).toBe('select * from "users" limit 100');
  expect(browseSql("postgres", table("audit.Order"), "public")).toBe(
    'select * from "audit"."Order" limit 100',
  );
  expect(browseSql("mysql", users, "public")).toBe("select * from `users` limit 100");
  const odd = { ...users, name: "a\\`b" };
  expect(browseSql("clickhouse", odd, "public")).toBe("select * from `a\\\\``b` limit 100");
});

test("format changes spaces only", () => {
  const sql =
    "select id,  'a  from b' as x -- from here\nfrom users u left join teams t on t.id = u.team_id where id in (select id from   x where a) and extract(year from now()) = 1 order by 1; delete from \"group by\" where 1=1";
  const done = formatSql(sql);
  expect(done.split("\n")).toEqual([
    "select id, 'a  from b' as x -- from here",
    "from users u",
    "left join teams t on t.id = u.team_id",
    "where id in (select id from x where a) and extract(year from now()) = 1",
    "order by 1;",
    'delete from "group by"',
    "where 1=1",
  ]);
  expect(formatSql(done)).toBe(done);
  expect(formatSql("select $$ a  from b $$")).toBe("select $$ a  from b $$");
  for (const as of ["select 'it\\'s  from'  x", "select 1  # from"]) expect(formatSql(as)).toBe(as);
});

test("highlight keeps text and escapes it", () => {
  const sql = "select count(*), '<b>' from \"x\" where a > 1 -- done";
  const html = highlightSql(sql);
  const text = html.replace(/<[^>]+>/g, "").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));
  expect(text).toBe(sql);
  expect(html).not.toContain("<b>");
  expect(html).toContain('<span class="text-violet-300">select</span>');
  expect(html).toContain('<span class="text-amber-200">count</span>');
});

test("wiping statements are spotted", () => {
  for (const sql of [
    "drop table x",
    "DELETE FROM x",
    "update x set a = 1; select 1 where 1",
    "update x set a = (select b from y where y.id = x.id)",
    "with gone as (delete from x returning *) select * from gone where a",
  ])
    expect(wipes(sql), sql).toBe(true);
  for (const sql of [
    "delete from x where id = 1",
    "select 'drop table x' -- truncate",
    "select * from x for update",
    "delete from x where id in (select id from y)",
    "insert into x values (1) on conflict do update set a = 1",
    "insert into x values (1) on duplicate key update a = 1",
    "create table x (id int references y on update cascade)",
  ])
    expect(wipes(sql), sql).toBe(false);
});

test("result columns find their table", () => {
  const [id, team, n] = describeColumns(
    'select * from public."users" where 1',
    ["id", "team_id", "n"],
    schema,
  );
  expect([id?.key, team?.to?.table, n]).toEqual([true, "public.teams", undefined]);
});

test("copies lose nothing", () => {
  const data = {
    columns: ["id", "id"],
    rows: [
      ["9007199254740993", 'a "b",\nc'],
      [null, ""],
    ],
  };
  expect(toCsv(data)).toBe('id,id\n9007199254740993,"a ""b"",\nc"\n,');
  expect(JSON.parse(toJson(data))[0]).toEqual({ id: "9007199254740993", id_2: 'a "b",\nc' });
});
