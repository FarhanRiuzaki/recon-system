// What database sources read, for Import Monitoring (DEC-067): publishedDbSources reads only the scope's spaces (their own
// sources and those shared to them, published database sources only) under row level security; tablesReadAnywhere
// answers across every space through recon_tables_read (drizzle/0088), names only, by the same rule as readsTable.
import { beforeEach, describe, expect, it } from "bun:test";
import { resetData } from "../../../../../test/helpers/app";
import { asAppRole, ownedByNonBypassingRole } from "../../../../../test/helpers/app-role";
import { db } from "../../../../kernel/db";
import { sql } from "drizzle-orm";
import { sourcePulls } from "../../../ingest";
import { spaces, withSpace } from "../../../spaces";
import { sources, sourceShares, sourceVersions } from "../../schema";
import { publishedDbSources, tablesReadAnywhere } from "../../tables";

let A: string, B: string, C: string;
const add = async (spaceId: string, code: string, kind: string, input: object | null, status = "published") => {
  const id = Bun.randomUUIDv7();
  await db.insert(sources).values({ id, spaceId, code, name: code.toUpperCase(), kind });
  if (input) await db.insert(sourceVersions).values({ id: Bun.randomUUIDv7(), spaceId, sourceId: id, version: 1, status, spec: { input: { kind, ...input } } });
  return id;
};

beforeEach(async () => {
  await resetData();
  await db.delete(spaces);
  [A, B, C] = [Bun.randomUUIDv7(), Bun.randomUUIDv7(), Bun.randomUUIDv7()];
  await db.insert(spaces).values([{ id: A, code: "a", name: "A" }, { id: B, code: "b", name: "B" }, { id: C, code: "c", name: "C" }]);
});

describe("publishedDbSources", () => {
  it("the scope's own and shared-in published database sources with their input, by name; never another space's, a draft or a file source", async () => {
    const kai = await add(A, "kai", "db_watermark", { table: "public.stg_kai_host" });
    const snap = await add(A, "snap", "db_snapshot", { query: "select * from stg_garuda_host where business_date = :business_date" });
    await add(A, "draft", "db_watermark", { table: "stg_draft_host" }, "draft");
    await add(A, "files", "file_inbox", { path: "x" });
    const shared = await add(B, "shared", "db_watermark", { table: "stg_shared_host" });
    await db.insert(sourceShares).values({ spaceId: B, sourceId: shared, toSpaceId: A });
    await add(B, "theirs", "db_watermark", { table: "stg_theirs_host" });
    const read = (spaceIds: string[]) => withSpace({ spaceIds, userId: null }, async (tx) => {
      await asAppRole(tx);
      return publishedDbSources(tx, spaceIds);
    });
    expect(await read([A])).toEqual([
      { id: kai, spaceId: A, name: "KAI", table: "public.stg_kai_host", query: null },
      { id: shared, spaceId: B, name: "SHARED", table: "stg_shared_host", query: null },
      { id: snap, spaceId: A, name: "SNAP", table: null, query: "select * from stg_garuda_host where business_date = :business_date" },
    ]);
    expect((await read([C])).map((s) => s.name)).toEqual([]);
    expect(await read([])).toEqual([]);
  });
});

describe("tablesReadAnywhere (recon_tables_read)", () => {
  it("which names a published source of any space reads, for a caller of no space too, by the same rule as the imports module's readsTable", async () => {
    const inputs: { table?: string; query?: string }[] = [
      { table: "stg_a_host" }, { table: "public.stg_b_host" }, { table: '"imports"."STG_C_HOST"' }, { table: "[dbo].[stg_d_host]" },
      { query: "SELECT x FROM stg_e_host WHERE d = :business_date" }, { query: 'select x from y join "public".stg_f_host on true' },
      { query: "select stg_g_host from z" }, { table: "stg_h_host_old" },
    ];
    for (const [i, input] of inputs.entries()) await add(i % 2 ? B : C, `s${i}`, input.table ? "db_watermark" : "db_snapshot", input);
    await add(A, "draft", "db_watermark", { table: "stg_i_host" }, "draft");
    const names = ["stg_a_host", "stg_b_host", "stg_c_host", "stg_d_host", "stg_e_host", "stg_f_host", "stg_g_host", "stg_h_host", "stg_i_host", "x';drop"];
    const read = await withSpace({ spaceIds: [], userId: null }, async (tx) => {
      await asAppRole(tx);
      return tablesReadAnywhere(names, tx);
    });
    // the same cases as readsTable's unit test (modules/imports/tests/unit/monitor.test.ts)
    expect([...read].sort()).toEqual(["stg_a_host", "stg_b_host", "stg_c_host", "stg_d_host", "stg_e_host", "stg_f_host"]);
    expect(await tablesReadAnywhere([])).toEqual(new Set());
  });
});

// Production's schema owner (kofisdb's kofisapp) is neither superuser nor BYPASSRLS, and source_versions/source_pulls
// force row level security on their owner too: both functions must still see every space (drizzle/0090), and leave
// the caller's scope as it was.
describe("as a non-bypassing owner (production)", () => {
  it("recon_tables_read still finds a table only another space's source reads; the caller's scope is unchanged", async () => {
    await add(B, "kai", "db_watermark", { table: "public.stg_kai_host" });
    let out: { read: string[]; scope: string } | undefined;
    await db.transaction(async (outer) => {
      await ownedByNonBypassingRole(outer, "recon_tables_read(text[])");
      out = await withSpace({ spaceIds: [A], userId: null }, async (tx) => {
        await asAppRole(tx);
        const read = [...await tablesReadAnywhere(["stg_kai_host", "stg_none_host"], tx)];
        const [s] = await tx.select({ s: sql<string>`current_setting('app.space_ids', true)` }).from(sql`(values (1)) v`);
        return { read, scope: s!.s };
      }, outer);
      outer.rollback();
    }).catch(() => {});
    expect(out).toEqual({ read: ["stg_kai_host"], scope: A });
  });

  it("recon_pull_refusals still counts another space's pulls; the caller's scope is unchanged", async () => {
    const src = await add(B, "kai", "db_watermark", { table: "stg_kai_host" });
    const at = new Date();
    const pull = (minutesAgo: number, refused: number) => ({
      id: Bun.randomUUIDv7(), spaceId: B, sourceId: src, startedAt: new Date(at.getTime() - minutesAgo * 60_000), finishedAt: new Date(at.getTime() - minutesAgo * 60_000 + 1000),
      status: refused ? "failed" : "nothing_new", refused, targetHost: "kofisdb.example", targetDatabase: "recon_engine_import",
    });
    await db.insert(sourcePulls).values([pull(10, 2), pull(40, 0), pull(60 * 30, 1)]);
    let out: { row: Record<string, unknown>; scope: string } | undefined;
    await db.transaction(async (outer) => {
      await ownedByNonBypassingRole(outer, "recon_pull_refusals(text, text, timestamptz)");
      out = await withSpace({ spaceIds: [C], userId: null }, async (tx) => {
        await asAppRole(tx);
        const [row] = await tx.select({ pulls1h: sql<number>`pulls_1h`, refused1h: sql<number>`refused_1h`, pulls7d: sql<number>`pulls_7d`, refused7d: sql<number>`refused_7d` })
          .from(sql`recon_pull_refusals(${"KOFISDB.example"}, ${"recon_engine_import"}, ${at.toISOString()}::timestamptz)`);
        const [s] = await tx.select({ s: sql<string>`current_setting('app.space_ids', true)` }).from(sql`(values (1)) v`);
        return { row: row!, scope: s!.s };
      }, outer);
      outer.rollback();
    }).catch(() => {});
    expect(out).toEqual({ row: { pulls1h: 2, refused1h: 2, pulls7d: 3, refused7d: 3 }, scope: C });
  });
});
