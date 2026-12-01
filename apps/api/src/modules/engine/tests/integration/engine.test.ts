// The engine end to end as the app role (appRoleDb: row level security on, as the worker's workerDb):
// - The Plan 3 gate (docs/recon/source-test-db.md "Kunci jawaban config gerbang Plan 3"): recon_source_test's tables
//   built in <test database>_src by the same seed SQL (scripts/source-test-seed.ts), pulled through the ingest pipeline
//   (ingest.pull handler, the gate mapping with amount unit minor), the gate config run over 2–5 Nov 2026; every
//   outcome per reference and the per-date strip. A rerun changes nothing (Focus 3); a simulation touches no live item.
// - Competing candidates on a tolerance pass (Focus 2), a held item (A1), a settlement on D+1 (A3), KSEI S10
//   (Duplicate) and a shared source (Focus 4, DEC-042), on records written directly.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import type { SQL } from "bun";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { sourceTestTables } from "../../../../../scripts/source-test-seed";
import { appRoleDb } from "../../../../../test/helpers/app-role";
import { holdTx, truncateAll } from "../../../../../test/helpers/db";
import { sourceDb } from "../../../../../test/helpers/source-db";
import { db } from "../../../../kernel/db";
import { QUEUES } from "../../../../kernel/jobs";
import { ensureMonthPartitions } from "../../../../kernel/partitions";
import { ingestHandlers, rawRows, records } from "../../../ingest";
import { reconConfigVersions } from "../../../recon";
import { calendars, sourceShares } from "../../../sources";
import { matchGroups, matchMembers, reconDays, reconItems, reconRuns } from "../../schema";
import { approvalRequests } from "../../../approvals";
import { actionRuns, postingGroupItems, postingGroups } from "../../../integrations";
import { classifyUnmatched, runRecon } from "../../service";
import { spaces, withSpace } from "../../../spaces";
import { ccyEq, D, D1, gateSource, gateSpec, makeSource, plainSource, put, range, recon, ref, spec, U } from "../fixtures";

type Probe = Awaited<ReturnType<typeof appRoleDb>>;
let probe: Probe, src: SQL, secret: Awaited<ReturnType<typeof sourceDb>>["secret"];
const A = Bun.randomUUIDv7(), B = Bun.randomUUIDv7();

/** A source of `spaceId` with version 1 published, connected to `<test>_src` (sourceDb). */
const source = (spaceId: string, spec: SourceSpec) => makeSource(spaceId, spec, secret);

/** Every live item of `configId` with its record's reference. */
const itemsOf = (configId: string) => db.select({ id: reconItems.id, side: reconItems.side, status: reconItems.status, reason: reconItems.breakReason, date: reconItems.businessDate, version: reconItems.version, ref: records.extRef })
  .from(reconItems).innerJoin(records, and(eq(records.id, reconItems.recordId), eq(records.businessDate, reconItems.businessDate)))
  .where(and(eq(reconItems.configId, configId), sql`${reconItems.simRunId} is null`)).orderBy(asc(records.extRef), asc(reconItems.side), asc(reconItems.id));
/** Every live group of `configId` (or of run `runId`) with its members' references, accounts, sides and amounts. */
async function groupsOf(configId: string, runId?: string) {
  const rows = await db.select({ id: matchGroups.id, pass: matchGroups.passNo, kind: matchGroups.kind, date: matchGroups.businessDate, evidence: matchGroups.evidence, side: matchMembers.side, ref: records.extRef, acct: records.accountRef, amount: matchMembers.signedAmount })
    .from(matchGroups).innerJoin(matchMembers, eq(matchMembers.groupId, matchGroups.id)).innerJoin(reconItems, eq(reconItems.id, matchMembers.itemId))
    .innerJoin(records, and(eq(records.id, reconItems.recordId), eq(records.businessDate, reconItems.businessDate)))
    .where(and(eq(matchGroups.configId, configId), runId ? eq(matchGroups.runId, runId) : sql`${matchGroups.simRunId} is null`))
    .orderBy(asc(matchGroups.id), asc(matchMembers.side), asc(records.accountRef));
  const by = new Map<string, { pass: number; kind: string; date: string; evidence: unknown; refs: string[]; accts: string[]; sides: string[]; amounts: (bigint | null)[] }>();
  for (const r of rows) {
    const g = by.get(r.id) ?? { pass: r.pass, kind: r.kind, date: r.date, evidence: r.evidence, refs: [], accts: [], sides: [], amounts: [] };
    g.refs.push(r.ref!); g.accts.push(r.acct ?? ""); g.sides.push(r.side); g.amounts.push(r.amount);
    by.set(r.id, g);
  }
  return [...by.values()];
}
const refsOf = (gs: { refs: string[] }[]) => [...new Set(gs.flatMap((g) => g.refs))].sort();
/** A run's per-side count; a 1:1 pass's counters (its items per side follow from its groups; broken split evenly). */
const side = (a: number, b = a) => ({ a, b });
const pass = (matched: number, suggested: number, broken: number, brokenRefs: number) => ({
  matched, suggested, broken, brokenRefs, matchedItems: side(matched), suggestedItems: side(suggested), brokenItems: side(broken / 2),
});

describe("the Plan 3 gate: source1 vs source2 of recon_source_test, 2–5 Nov 2026", () => {
  let gate: Awaited<ReturnType<typeof recon>>;
  let firstRun: string, gateSides: [string, string];
  beforeAll(async () => {
    await truncateAll();
    await db.insert(spaces).values([{ id: A, code: "a", name: "A" }, { id: B, code: "b", name: "B" }]);
    await db.insert(calendars).values({ id: Bun.randomUUIDv7(), code: "id-default", name: "Default", weekend: [6, 7], holidays: [] });
    await src.unsafe("create schema if not exists core");
    await src.begin((tx) => tx.unsafe(sourceTestTables()));
    const [s1, s2] = [await source(A, gateSource(1)), await source(A, gateSource(2))];
    const pull = ingestHandlers(probe)[QUEUES.ingestPull]!;
    for (const s of [s1, s2]) await pull({ id: "t", data: { spaceId: s.spaceId, sourceId: s.sourceId } });
    const n = await db.select({ s: records.sourceId, n: sql<number>`count(*)::int` }).from(records).groupBy(records.sourceId);
    expect(n.map((x) => x.n)).toEqual([1000, 1000]);
    gateSides = [s1.sourceId, s2.sourceId];
    gate = await recon(A, gateSpec(...gateSides));
  }, 60_000);

  it("matches the answer key per reference and per date", async () => {
    const t0 = performance.now();
    const run = await runRecon(probe, { ...gate, mode: "manual", from: "2026-11-02", to: "2026-11-05" });
    console.log(`gate run 2–5 Nov: ${Math.round(performance.now() - t0)} ms`);
    firstRun = run.runId;
    // DEC-064: what a date's step leaves unpaired is unmatch at once, so nothing waits at the run's end, and pass 3's
    // pairs a day apart (its earlier member unmatch by then) are proposals on that unmatch, not suggested groups
    expect(run.counters).toEqual({
      intake: side(1000), replaced: side(0), passes: { 1: pass(937, 0, 30, 10), 2: pass(0, 14, 0, 0), 3: pass(0, 0, 0, 0) }, open: side(0),
    });

    const groups = await groupsOf(gate.configId);
    const auto = groups.filter((g) => g.kind === "auto"), p2 = groups.filter((g) => g.pass === 2), p3 = groups.filter((g) => g.pass === 3);
    expect([auto.length, p2.length, p3.length, groups.length]).toEqual([937, 14, 0, 951]);
    expect(auto.every((g) => g.pass === 1 && g.refs[0] === g.refs[1] && g.sides.join() === "a,b")).toBe(true);
    expect(refsOf(auto)).toEqual(range(1, 940, [931, 932, 933]));
    expect(p2.every((g) => g.kind === "suggested" && g.refs[0] === g.refs[1] && g.amounts[1]! - g.amounts[0]! === 50000n)).toBe(true);
    expect(refsOf(p2)).toEqual(range(941, 955, [950]));
    const proposed = await db.select({ ref: records.extRef, side: reconItems.side, other: reconItems.proposedItemId }).from(reconItems)
      .innerJoin(records, and(eq(records.id, reconItems.recordId), eq(records.businessDate, reconItems.businessDate)))
      .where(and(eq(reconItems.configId, gate.configId), isNull(reconItems.simRunId), eq(reconItems.status, "break"), eq(reconItems.proposedPass, 3)));
    // each member of those pairs is unmatch with the other proposed (one click to match them)
    expect(proposed.map((x) => `${x.side}${x.ref}`).sort()).toEqual([...range(956, 965).map((r) => `a${r}`), ...range(956, 965).map((r) => `b${r}`)]);
    // evidence: per predicate passed + delta, how the pair was chosen, the version and run
    expect(p2[0]!.evidence).toMatchObject({
      pass: 2, name: "Amount tolerance", configVersionId: gate.versionId, runId: run.runId, chosen: "mutual unique best",
      predicates: [{ op: "amount_abs_tol", field: "amount_minor", passed: true, delta: 50000 }, { op: "eq", field: "currency", passed: true, delta: null }],
    });

    const items = await itemsOf(gate.configId);
    const dup = items.filter((i) => i.status === "break" && i.reason === "Duplicate");
    expect(dup.length).toBe(30);
    expect([...new Set(dup.map((i) => i.ref))].sort()).toEqual(range(966, 975));
    // the rest of the unpaired items: unmatch with the near-miss classifier's reason, nothing open
    const unmatch = (side: string, reason: string) => items.filter((i) => i.status === "break" && i.side === side && i.reason === reason).map((i) => i.ref).sort();
    for (const [side, only] of [["a", [...range(956, 965), ...range(976, 995)]], ["b", range(996, 1015)]] as const) {
      expect(unmatch(side, "Currency differs")).toEqual(range(931, 933));
      expect(unmatch(side, "Amount differs")).toEqual([ref(950)]);
      expect(unmatch(side, "No counterpart")).toEqual([...only].sort());
    }
    expect(unmatch("b", "Date differs")).toEqual(range(956, 965));
    expect(items.filter((i) => i.status === "open").length).toBe(0);
    expect(items.filter((i) => i.status === "suggested").length).toBe(28);

    // the per-date strip: a group on its latest member's date, an item without a pair on its own
    const strip = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05"].map((d) => [
      d, auto.filter((g) => g.date === d).length, [...p2, ...p3].filter((g) => g.date === d).length,
      items.filter((i) => i.status === "open" && i.side === "a" && i.date === d).length, items.filter((i) => i.status === "open" && i.side === "b" && i.date === d).length,
      dup.filter((i) => i.date === d).length,
    ]);
    expect(strip).toEqual([
      ["2026-11-02", 312, 5, 0, 0, 12],
      ["2026-11-03", 313, 5, 0, 0, 9],
      ["2026-11-04", 312, 4, 0, 0, 9],
      ["2026-11-05", 0, 0, 0, 0, 0],
    ]);
    expect((await db.select({ status: reconRuns.status }).from(reconRuns).where(eq(reconRuns.id, run.runId)))[0]!.status).toBe("succeeded");
  }, 60_000);

  it("the near-miss classifier reads only, and finds nothing open once a live run has ended (DEC-064)", async () => {
    const before = await itemsOf(gate.configId);
    const rows = await withSpace({ spaceIds: [A], userId: null }, (tx) => classifyUnmatched(tx, { ...gate, simRunId: null, from: "2026-11-02", to: "2026-11-05" }), probe);
    expect(rows).toEqual([]);
    expect(await itemsOf(gate.configId)).toEqual(before);
  }, 60_000);

  it("Focus 3: the same run again changes nothing (no group, no item moved)", async () => {
    const before = [await itemsOf(gate.configId), await groupsOf(gate.configId)];
    const again = await runRecon(probe, { ...gate, mode: "rerun", from: "2026-11-02", to: "2026-11-05" });
    expect(again.counters).toEqual({
      intake: side(0), replaced: side(0), passes: { 1: pass(0, 0, 0, 0), 2: pass(0, 0, 0, 0), 3: pass(0, 0, 0, 0) }, open: side(0),
    });
    expect([await itemsOf(gate.configId), await groupsOf(gate.configId)]).toEqual(before);
    expect((await groupsOf(gate.configId, firstRun)).length).toBe(951);
  }, 60_000);

  it("a simulation of a draft gives the same answer in its own rows and touches no live item", async () => {
    const live = [await itemsOf(gate.configId), await groupsOf(gate.configId)];
    const draft = Bun.randomUUIDv7();
    await db.insert(reconConfigVersions).values({ id: draft, configId: gate.configId, spaceId: A, version: 2, status: "draft", spec: gateSpec(...gateSides), specHash: "h2", matchingHash: "h2", makerId: U });
    const sim = await runRecon(probe, { ...gate, versionId: draft, mode: "simulation", from: "2026-11-02", to: "2026-11-05" });
    expect(sim.counters.passes).toEqual({ 1: pass(937, 0, 30, 10), 2: pass(0, 14, 0, 0), 3: pass(0, 10, 0, 0) });
    expect((await groupsOf(gate.configId, sim.runId)).length).toBe(961);
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(reconItems).where(eq(reconItems.simRunId, sim.runId)))[0]!.n).toBe(2000);
    expect([await itemsOf(gate.configId), await groupsOf(gate.configId)]).toEqual(live);
    // the near-miss classifier gives the simulation's open items the reasons the live run wrote when it made them unmatch
    // (DEC-064), but for pass 3's pairs a day apart: suggested in the simulation, unmatch with their pair proposed live
    const rows = await withSpace({ spaceIds: [A], userId: null }, (tx) => classifyUnmatched(tx, { ...gate, versionId: draft, simRunId: sim.runId, from: "2026-11-02", to: "2026-11-05" }), probe);
    const rec = new Map((await db.select({ id: reconItems.id, rid: reconItems.recordId }).from(reconItems).where(eq(reconItems.configId, gate.configId))).map((x) => [x.id, x.rid]));
    const order = (x: unknown[], y: unknown[]) => `${String(x[0])}${String(x[1])}`.localeCompare(`${String(y[0])}${String(y[1])}`);
    const live2 = await db.select({ rid: reconItems.recordId, side: reconItems.side, date: reconItems.businessDate, reason: reconItems.breakReason }).from(reconItems)
      .where(and(eq(reconItems.configId, gate.configId), isNull(reconItems.simRunId), eq(reconItems.status, "break"), sql`${reconItems.breakReason} <> 'Duplicate'`, isNull(reconItems.proposedPass)));
    expect(rows.length).toBe(48);
    expect(rows.map((r): unknown[] => [rec.get(r.itemId), r.side, r.businessDate, r.reason]).sort(order)).toEqual(live2.map((x) => [x.rid, x.side, x.date, x.reason]).sort(order));
    // a draft never runs live
    const e = await runRecon(probe, { ...gate, versionId: draft, mode: "manual", from: "2026-11-02" }).catch((x: unknown) => x);
    expect((e as Error).message).toBe("Only the published version of a recon runs.");
  }, 60_000);
});

// ------------------------------------------------------------------------------------------------ records written directly

describe("cases on records written directly", () => {
  beforeEach(async () => {
    await truncateAll();
    await db.insert(spaces).values([{ id: A, code: "a", name: "A" }, { id: B, code: "b", name: "B" }]);
    await db.transaction((tx) => ensureMonthPartitions(tx, records, new Date(`${D}T00:00:00Z`), 1));
  });

  it("Focus 2: competing candidates on a tolerance pass never give a wrong pair; a tie is only suggested", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    // K1: b1 is closer to a2 (100) than to a1 (400); a greedy pass in A's order would pair a1–b1. K2: b2 and b3 tie for a3.
    await put(sa, [{ ref: "K1", amount: 1_000_000n }, { ref: "K1", amount: 1_000_500n }, { ref: "K2", amount: 500_000n }]);
    await put(sb, [{ ref: "K1", amount: 1_000_400n }, { ref: "K2", amount: 500_100n }, { ref: "K2", amount: 499_900n }]);
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, [
      { no: 1, name: "Tolerance", cardinality: "1:1", blocking: ["ext_ref"], accept: "auto", on_ambiguous: "suggest",
        predicates: [{ op: "amount_abs_tol", field: "amount_minor", tolerance: { IDR: "1000.00" } }, ccyEq] },
    ]));
    const run = await runRecon(probe, { ...r, mode: "manual", from: D });
    expect(run.counters.passes).toMatchObject({ 1: { matched: 1, suggested: 1, broken: 0 } });
    const groups = await groupsOf(r.configId);
    const auto = groups.find((g) => g.kind === "auto")!;
    expect([auto.refs, auto.amounts]).toEqual([["K1", "K1"], [1_000_500n, 1_000_400n]]);
    const tie = groups.find((g) => g.kind === "suggested")!;
    expect([tie.refs, tie.amounts[0]]).toEqual([["K2", "K2"], 500_000n]);
    expect(tie.evidence).toMatchObject({ chosen: "tie broken by business date, event time, record id" });
    // the two left unpaired are unmatch at the run's end (DEC-064)
    const left = (await itemsOf(r.configId)).filter((i) => i.status === "break");
    expect(left.map((i) => [i.ref, i.side, i.reason])).toEqual([["K1", "a", "No counterpart"], ["K2", "b", "No counterpart"]]);
  });

  it("A1: an item another transaction holds is skipped; the run succeeds and never waits for it", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    await put(sa, [{ ref: "R1", amount: 100n }, { ref: "R2", amount: 200n }]);
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, [gateSpec("", "").passes[0]]));
    await runRecon(probe, { ...r, mode: "manual", from: D }); // items of side A, unmatch at the run's end (DEC-064)
    await put(sb, [{ ref: "R1", amount: 100n }, { ref: "R2", amount: 200n }]);
    const [held] = (await itemsOf(r.configId)).filter((i) => i.ref === "R1");
    // an operator's change, not committed yet: guarded by state and version, as Plan 5's actions are
    const hold = await holdTx((tx) => tx.update(reconItems).set({ breakReason: "Held", version: sql`${reconItems.version} + 1` })
      .where(and(eq(reconItems.id, held!.id), eq(reconItems.status, "break"), eq(reconItems.version, held!.version))));
    try {
      const run = await runRecon(probe, { ...r, mode: "manual", from: D });
      expect(run.counters.passes).toMatchObject({ 1: { matched: 1, suggested: 0, broken: 0 } });
    } finally {
      await hold.commit();
    }
    expect(refsOf(await groupsOf(r.configId))).toEqual(["R2"]);
    const items = await itemsOf(r.configId);
    expect(items.filter((i) => i.ref === "R1").map((i) => [i.side, i.status, i.reason, i.version])).toEqual([["a", "break", "Held", 2], ["b", "break", "No counterpart", 1]]);
    // committed meanwhile: the next run reads it as it is now; an unmatch is in every pool (DEC-064), so the pair matches
    await runRecon(probe, { ...r, mode: "manual", from: D });
    expect((await itemsOf(r.configId)).filter((i) => i.ref === "R1").map((i) => i.status)).toEqual(["matched", "matched"]);
  });
  it("A3: three transactions of D and their settlement on D+1 make one N:1 group, across dates within carry over", async () => {
    const [txn, stl] = [await source(A, plainSource()), await source(A, plainSource())];
    await put(txn, [{ ref: "T1", amount: 100n, sref: "ST1" }, { ref: "T2", amount: 250n, sref: "ST1" }, { ref: "T3", amount: 650n, sref: "ST1" }, { ref: "T4", amount: 50n, sref: "ST2" }]);
    await put(stl, [{ ref: "S1", amount: 1000n, sref: "ST1", date: D1 }, { ref: "S2", amount: 60n, sref: "ST2", date: D1 }]);
    const passes = [
      { no: 1, name: "Settlement", cardinality: "N:1", blocking: ["attrs.settlement_ref"], accept: "auto", on_ambiguous: "break",
        predicates: [{ op: "eq_sum", field: "amount_minor", tolerance: {} }, ccyEq] },
    ];
    const r = await recon(A, spec(txn.sourceId, stl.sourceId, passes));
    const run = await runRecon(probe, { ...r, mode: "manual", from: D, to: D1 });
    expect(run.counters.passes).toMatchObject({ 1: { matched: 1, suggested: 0, broken: 0 } });
    const [g, ...more] = await groupsOf(r.configId);
    expect(more).toEqual([]);
    expect([g!.kind, g!.date, g!.refs.sort(), g!.sides.sort().join("")]).toEqual(["auto", D1, ["S1", "T1", "T2", "T3"], "aaab"]);
    expect(g!.evidence).toMatchObject({ chosen: "group sum, one counterpart", predicates: [{ op: "eq_sum", sum: 1000, one: 1000, delta: 0, members: 3 }, { op: "eq" }] });
    // ST2's sum is 50 against 60: unmatch at the run's end (DEC-064), still in later runs' pools within carry over
    expect((await itemsOf(r.configId)).filter((i) => i.status !== "matched").map((i) => [i.ref, i.status])).toEqual([["S2", "break"], ["T4", "break"]]);
    // carry over 0: a settlement on D+1 never meets transactions of D
    const r0 = await recon(A, spec(txn.sourceId, stl.sourceId, passes, 0));
    expect((await runRecon(probe, { ...r0, mode: "manual", from: D, to: D1 })).counters.passes).toMatchObject({ 1: { matched: 0, suggested: 0, broken: 0 } });
  });

  it("KSEI S10 (ksei-sample-data.md): one KSEI row and two Medallion rows of a SID break as Duplicate; S09 and S11 are unmatch", async () => {
    const sid = (n: number) => `TSTSID0000000${String(n).padStart(2, "0")}`;
    const [ksei, medallion] = [await source(A, plainSource()), await source(A, plainSource())];
    await put(ksei, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ acct: sid(n), ref: `K${n}` })));
    await put(medallion, [1, 2, 3, 4, 5, 6, 7, 8, 11, 10, 10].map((n) => ({ acct: sid(n), ref: `M${n}` })));
    const r = await recon(A, spec(ksei.sourceId, medallion.sourceId, [
      { no: 1, name: "SID", cardinality: "1:1", blocking: [], accept: "auto", on_ambiguous: "break", predicates: [{ op: "eq", field: "account_ref" }] },
    ], 0));
    const run = await runRecon(probe, { ...r, mode: "daily", from: D });
    expect(run.counters).toMatchObject({ intake: { a: 10, b: 11 }, replaced: { a: 0, b: 0 }, passes: { 1: { matched: 8, suggested: 0, broken: 3 } }, open: { a: 0, b: 0 } });
    const items = await itemsOf(r.configId);
    expect(items.filter((i) => i.status === "break").map((i) => [i.ref, i.reason])).toEqual([["K10", "Duplicate"], ["K9", "No counterpart"], ["M10", "Duplicate"], ["M10", "Duplicate"], ["M11", "No counterpart"]]);
  });

  it("Focus 4: a recon of space B reads a source of A shared to it, never one that is not; its rows are B's", async () => {
    const shared = await source(A, plainSource()), notShared = await source(A, plainSource()), own = await source(B, plainSource());
    await db.insert(sourceShares).values({ spaceId: A, sourceId: shared.sourceId, toSpaceId: B });
    await put(shared, [{ ref: "R1", amount: 1n }, { ref: "R2", amount: 2n }]);
    await put(notShared, [{ ref: "R1", amount: 1n }]);
    await put(own, [{ ref: "R1", amount: 1n }]);
    const pass = [{ no: 1, name: "Ref", cardinality: "1:1", blocking: [], accept: "auto", on_ambiguous: "break", predicates: [{ op: "eq", field: "ext_ref" }] }];
    const ok = await recon(B, spec(shared.sourceId, own.sourceId, pass));
    const run = await runRecon(probe, { ...ok, mode: "manual", from: D });
    expect(run.counters).toMatchObject({ intake: { a: 2, b: 1 }, passes: { 1: { matched: 1 } } });
    expect(new Set((await db.select({ s: reconItems.spaceId }).from(reconItems)).map((x) => x.s))).toEqual(new Set([B]));

    const bad = await recon(B, spec(notShared.sourceId, own.sourceId, pass));
    const e = await runRecon(probe, { ...bad, mode: "manual", from: D }).catch((x: unknown) => x);
    expect((e as Error).message).toBe("Side A: this space can't read a published version of its source.");
    expect(await db.select().from(reconItems).where(eq(reconItems.configId, bad.configId))).toEqual([]);
    // the same config run as space A (the source's owner) is not found: a config is its own space's
    const other = await runRecon(probe, { ...ok, spaceId: A, mode: "manual", from: D }).catch((x: unknown) => x);
    expect((other as Error).message).toBe("This recon version doesn't exist.");
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(reconRuns).where(inArray(reconRuns.configId, [ok.configId, bad.configId])))[0]!.n).toBe(1);
  });

  const exact = (o: { accept?: string; on_ambiguous?: string } = {}) => [{ no: 1, name: "Exact", cardinality: "1:1", blocking: [], accept: "auto", on_ambiguous: "break",
    predicates: [{ op: "eq", field: "ext_ref" }, { op: "eq", field: "amount_minor" }, ccyEq], ...o }];

  it("I1: duplicates of a key held as many times on both sides pair in record order (FIFO); 3:2 breaks as Duplicate", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    // record order = business date, event time, record id: A's second record is its first by event time
    await put(sa, [{ ref: "X", amount: 100n, acct: "a-late", et: "2026-11-02T03:05:00Z" }, { ref: "X", amount: 100n, acct: "a-early", et: "2026-11-02T03:00:00Z" }]);
    await put(sb, [{ ref: "X", amount: 100n, acct: "b-early", et: "2026-11-02T03:01:00Z" }, { ref: "X", amount: 100n, acct: "b-late", et: "2026-11-02T03:06:00Z" }]);
    await put(sa, [1, 2, 3].map(() => ({ ref: "Y", amount: 5n })));
    await put(sb, [1, 2].map(() => ({ ref: "Y", amount: 5n })));
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact()));
    const run = await runRecon(probe, { ...r, mode: "manual", from: D });
    expect(run.counters.passes).toMatchObject({ 1: { matched: 2, suggested: 0, broken: 5 } });
    const groups = await groupsOf(r.configId);
    expect(groups.map((g) => [g.kind, g.accts.join("+")]).sort()).toEqual([["auto", "a-early+b-early"], ["auto", "a-late+b-late"]]);
    expect(groups[0]!.evidence).toMatchObject({ chosen: "duplicates paired in order: business date, event time, record id" });
    expect((await itemsOf(r.configId)).filter((i) => i.ref === "Y").map((i) => i.reason)).toEqual(Array(5).fill("Duplicate"));
  });

  it("I2: a competitor another transaction holds still competes: nothing of its key is matched or called a Duplicate until it is free", async () => {
    const [ksei, medallion] = [await source(A, plainSource()), await source(A, plainSource())];
    const r = await recon(A, spec(ksei.sourceId, medallion.sourceId, [
      { no: 1, name: "SID", cardinality: "1:1", blocking: [], accept: "auto", on_ambiguous: "break", predicates: [{ op: "eq", field: "account_ref" }] },
    ], 0));
    await put(medallion, [{ ref: "M10", acct: "SID10" }, { ref: "M10b", acct: "SID10" }]);
    await runRecon(probe, { ...r, mode: "daily", from: D });
    await put(ksei, [{ ref: "K10", acct: "SID10" }]);
    const held = (await itemsOf(r.configId)).find((i) => i.ref === "M10b")!;
    const hold = await holdTx((tx) => tx.select({ id: reconItems.id }).from(reconItems).where(eq(reconItems.id, held.id)).for("update"));
    try {
      const run = await runRecon(probe, { ...r, mode: "daily", from: D });
      expect(run.counters.passes).toMatchObject({ 1: { matched: 0, suggested: 0, broken: 0 } });
    } finally {
      await hold.rollback();
    }
    // unpaired at each run's end, so unmatch "No counterpart" meanwhile (DEC-064), K10 too
    expect((await itemsOf(r.configId)).map((i) => [i.ref, i.status, i.reason])).toEqual([["K10", "break", "No counterpart"], ["M10", "break", "No counterpart"], ["M10b", "break", "No counterpart"]]);
    // free now: the key's three meet in the pool and take the pass's reason
    await runRecon(probe, { ...r, mode: "daily", from: D });
    expect((await itemsOf(r.configId)).map((i) => [i.ref, i.reason])).toEqual([["K10", "Duplicate"], ["M10", "Duplicate"], ["M10b", "Duplicate"]]);
    // a run again changes nothing
    const before = await itemsOf(r.configId);
    await runRecon(probe, { ...r, mode: "daily", from: D });
    expect(await itemsOf(r.configId)).toEqual(before);
  });

  it("I3: a side that negates its amounts meets the other's opposite booking; a batch nets its refund; members keep their own sign", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    await put(sa, [{ ref: "S", amount: 100n, dir: "debit" }]);
    await put(sb, [{ ref: "S", amount: 100n, dir: "credit" }]);
    const negated = (passes: unknown[], carry = 1) => {
      const x = spec(sa.sourceId, sb.sourceId, passes, carry);
      return { ...x, sides: [x.sides[0], { ...x.sides[1], amount_sign: "negate" }] };
    };
    const plain = await recon(A, spec(sa.sourceId, sb.sourceId, exact()));
    expect((await runRecon(probe, { ...plain, mode: "manual", from: D })).counters.passes).toMatchObject({ 1: { matched: 0, suggested: 0, broken: 0 } });
    const r = await recon(A, negated(exact()));
    expect((await runRecon(probe, { ...r, mode: "manual", from: D })).counters.passes).toMatchObject({ 1: { matched: 1, suggested: 0, broken: 0 } });
    expect((await groupsOf(r.configId))[0]!.amounts).toEqual([-100n, 100n]);

    // a batch: two credits and a refund (debit) of side A against one settlement booked as a debit on side B
    const [ta, tb] = [await source(A, plainSource()), await source(A, plainSource())];
    await put(ta, [{ ref: "T1", amount: 100n, sref: "B1" }, { ref: "T2", amount: 250n, sref: "B1" }, { ref: "R1", amount: 50n, dir: "debit", sref: "B1" }]);
    await put(tb, [{ ref: "STL", amount: 300n, dir: "debit", sref: "B1" }]);
    const batch = spec(ta.sourceId, tb.sourceId, [{ no: 1, name: "Batch", cardinality: "N:1", blocking: ["attrs.settlement_ref"], accept: "auto", on_ambiguous: "break",
      predicates: [{ op: "eq_sum", field: "amount_minor", tolerance: {} }, ccyEq] }]);
    const g = await recon(A, { ...batch, sides: [batch.sides[0], { ...batch.sides[1], amount_sign: "negate" }] });
    expect((await runRecon(probe, { ...g, mode: "manual", from: D })).counters.passes).toMatchObject({ 1: { matched: 1, suggested: 0, broken: 0 } });
    const [grp] = await groupsOf(g.configId);
    expect(grp!.amounts.map(String).sort()).toEqual(["-300", "-50", "100", "250"]);
    expect(grp!.evidence).toMatchObject({ predicates: [{ op: "eq_sum", sum: 300, one: 300, delta: 0, members: 3 }, { op: "eq" }] });
  });

  it("I6: an item whose record was replaced closes and stops counting, unmatch or open; the new record is a new item", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    const [old] = await put(sa, [{ ref: "P", amount: 100n }]);
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact()));
    await runRecon(probe, { ...r, mode: "manual", from: D });
    const [fresh] = await put(sa, [{ ref: "P", amount: 120n }]);
    await db.update(records).set({ supersededBy: fresh! }).where(eq(records.id, old!));
    const run = await runRecon(probe, { ...r, mode: "manual", from: D });
    expect(run.counters).toMatchObject({ intake: { a: 1, b: 0 }, replaced: { a: 1, b: 0 }, open: { a: 0, b: 0 } });
    // the old one was unmatch since the first run's end (DEC-064); the new one is unmatch at this run's end
    expect((await itemsOf(r.configId)).map((i) => [i.status, i.reason, i.version])).toEqual([["closed", "Source row replaced", 2], ["break", "No counterpart", 1]]);
  });

  it("REC-FUT-15: a match whose record was replaced is reversed (source_changed), its items reopen, the new record pairs again", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    const [old] = await put(sa, [{ ref: "P", amount: 100n }]);
    await put(sb, [{ ref: "P", amount: 100n }]);
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact()));
    const first = await runRecon(probe, { ...r, mode: "manual", from: D });
    expect(first.counters.passes).toMatchObject({ 1: { matched: 1 } });
    // the mutable source sends the row again, changed: the old record is replaced by the new one
    const [fresh] = await put(sa, [{ ref: "P", amount: 100n }]);
    await db.update(records).set({ supersededBy: fresh! }).where(eq(records.id, old!));
    const run = await runRecon(probe, { ...r, mode: "manual", from: D });
    const groups = await db.select({ run: matchGroups.runId, by: matchGroups.reversedBy, why: matchGroups.reverseReason, at: matchGroups.reversedAt })
      .from(matchGroups).where(eq(matchGroups.configId, r.configId)).orderBy(asc(matchGroups.createdAt));
    // the first group reversed by the second run, the new record paired again in a new group
    expect(groups.map((g) => [g.run === first.runId, g.by, g.why, g.at !== null])).toEqual([[true, run.runId, "source_changed", true], [false, null, null, false]]);
    expect(run.counters).toMatchObject({ replaced: { a: 1, b: 0 }, passes: { 1: { matched: 1 } }, open: { a: 0, b: 0 } });
    // the replaced item closed, side B's item reopened and matched again, the new record's item matched
    expect((await itemsOf(r.configId)).map((i) => [i.side, i.status, i.reason]).sort()).toEqual([["a", "closed", "Source row replaced"], ["a", "matched", null], ["b", "matched", null]]);
  });

  it("a row deleted at the source (spec deleted_when): its automatic match is reversed, its item closes \"Source row deleted\", an unmatch item too", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    const [pa, ua] = await put(sa, [{ ref: "P", amount: 100n }, { ref: "U", amount: 7n }]);
    await put(sb, [{ ref: "P", amount: 100n }]);
    // a mutable source's records carry their key; ingest voids a deleted row's record with its tombstone (a raw row's id)
    await db.update(records).set({ naturalKey: sql`${records.extRef}` }).where(eq(records.sourceId, sa.sourceId));
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact()));
    const first = await runRecon(probe, { ...r, mode: "manual", from: D });
    expect(first.counters.passes).toMatchObject({ 1: { matched: 1 } });
    await db.update(records).set({ supersededBy: Bun.randomUUIDv7() }).where(inArray(records.id, [pa!, ua!]));
    const run = await runRecon(probe, { ...r, mode: "manual", from: D });
    const [g] = await db.select({ by: matchGroups.reversedBy, why: matchGroups.reverseReason }).from(matchGroups).where(eq(matchGroups.configId, r.configId));
    expect(g).toEqual({ by: run.runId, why: "source_changed" });
    expect(run.counters).toMatchObject({ intake: { a: 0, b: 0 }, replaced: { a: 2, b: 0 } });
    // the deleted rows' items closed with the deletion's reason; side B's item, reopened, is unmatch now
    expect((await itemsOf(r.configId)).map((i) => [i.side, i.ref, i.status, i.reason])).toEqual([
      ["a", "P", "closed", "Source row deleted"], ["b", "P", "break", "No counterpart"], ["a", "U", "closed", "Source row deleted"],
    ]);
  });

  it("a row that no longer passes its source's conditions (owner, 2 Dec): its match is reversed and its item closes with that reason", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    const [pa] = await put(sa, [{ ref: "P", amount: 100n }]);
    await put(sb, [{ ref: "P", amount: 100n }]);
    await db.update(records).set({ naturalKey: sql`${records.extRef}` }).where(eq(records.sourceId, sa.sourceId));
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact()));
    expect((await runRecon(probe, { ...r, mode: "manual", from: D })).counters.passes).toMatchObject({ 1: { matched: 1 } });
    // ingest voided it: a tombstone raw row saying why (raw_rows.void_reason), named by the record's superseded_by
    const tomb = Bun.randomUUIDv7();
    await db.insert(rawRows).values({ id: tomb, spaceId: A, sourceId: sa.sourceId, origin: "pull", originId: Bun.randomUUIDv7(), lineNo: 1, payload: {}, rowHash: tomb, businessDate: D, voidReason: "conditions" });
    await db.update(records).set({ supersededBy: tomb }).where(eq(records.id, pa!));
    await runRecon(probe, { ...r, mode: "manual", from: D });
    expect((await itemsOf(r.configId)).map((i) => [i.side, i.ref, i.status, i.reason])).toEqual([
      ["a", "P", "closed", "Source row no longer passes the source's conditions"], ["b", "P", "break", "No counterpart"],
    ]);
  });

  it("a record replaced, then its new version deleted before the engine read it, closes as deleted; replaced while the key still counts stays replaced", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    const [x, y] = await put(sa, [{ ref: "X", amount: 1n }, { ref: "Y", amount: 2n }]);
    await db.update(records).set({ naturalKey: sql`${records.extRef}` }).where(eq(records.sourceId, sa.sourceId));
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact()));
    await runRecon(probe, { ...r, mode: "manual", from: D });
    // X: a new version replaced it, then the source deleted the row (its new version voided); Y: a new version counts
    const [x2, y2] = await put(sa, [{ ref: "X", amount: 3n }, { ref: "Y", amount: 4n }]);
    await db.update(records).set({ naturalKey: sql`${records.extRef}` }).where(inArray(records.id, [x2!, y2!]));
    await db.update(records).set({ supersededBy: x2! }).where(eq(records.id, x!));
    await db.update(records).set({ supersededBy: y2! }).where(eq(records.id, y!));
    await db.update(records).set({ supersededBy: Bun.randomUUIDv7() }).where(eq(records.id, x2!));
    await runRecon(probe, { ...r, mode: "manual", from: D });
    expect((await itemsOf(r.configId)).map((i) => [i.ref, i.status, i.reason])).toEqual([["X", "closed", "Source row deleted"], ["Y", "closed", "Source row replaced"], ["Y", "break", "No counterpart"]]);
  });

  describe("matches made by hand when the source deletes or changes a record (owner, 30 Nov)", () => {
    // side A: a mutable source that deletes rows (deleted_when); its records carry their key
    const voiding = (): SourceSpec => ({ ...plainSource(), mutable: true, key_fields: ["ref"], deleted_when: { field: "del" },
      fields: [...plainSource().fields, { name: "del", type: "datetime", nullable: true, trim: true }] } as SourceSpec);
    type Pair = { n: number; kind?: "manual" | "force"; res?: "MATCHED_MANUAL" | "FORCE_MATCHED"; date?: string };
    /** Sources, a recon, one run (every item unmatch), then a match made by a person per pair (Pn with Qn). */
    async function setup(pairs: Pair[], carry = 1) {
      const [sa, sb] = [await source(A, voiding()), await source(A, plainSource())];
      await put(sa, pairs.map((p) => ({ ref: `P${p.n}`, amount: BigInt(p.n), date: p.date ?? D })));
      await put(sb, pairs.map((p) => ({ ref: `Q${p.n}`, amount: BigInt(p.n), date: p.date ?? D })));
      await db.update(records).set({ naturalKey: sql`${records.extRef}` }).where(eq(records.sourceId, sa.sourceId));
      const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact(), carry));
      await runRecon(probe, { ...r, mode: "manual", from: D, to: D1 });
      const items = await itemsOf(r.configId);
      const id = (ref: string) => items.find((i) => i.ref === ref)!.id;
      const groups: string[] = [];
      for (const p of pairs) {
        const g = Bun.randomUUIDv7();
        groups[p.n] = g;
        await db.insert(matchGroups).values({ id: g, spaceId: A, configId: r.configId, configVersionId: r.versionId, runId: null, passNo: 0, kind: p.kind ?? "manual", businessDate: p.date ?? D, evidence: {} });
        await db.insert(matchMembers).values([{ groupId: g, spaceId: A, itemId: id(`P${p.n}`), side: "a" }, { groupId: g, spaceId: A, itemId: id(`Q${p.n}`), side: "b" }]);
        await db.update(reconItems).set({ status: "matched", breakState: "resolved", resolution: p.res ?? "MATCHED_MANUAL" }).where(inArray(reconItems.id, [id(`P${p.n}`), id(`Q${p.n}`)]));
      }
      return { sa, sb, r, id, groups };
    }
    const request = (r: { configId: string; versionId: string }, itemId: string, itemIds: string[], kind: string, status: string) => ({
      id: Bun.randomUUIDv7(), spaceId: A, configId: r.configId, kind, itemId, itemIds, label: "x", note: "n", status, configVersionId: r.versionId,
    });
    const run = (r: { spaceId: string; configId: string; versionId: string }, from = D, to = D1) => runRecon(probe, { ...r, mode: "manual", from, to });
    const groupsOf2 = async (configId: string) => new Map((await db.select({ id: matchGroups.id, by: matchGroups.reversedBy, why: matchGroups.reverseReason }).from(matchGroups)
      .where(eq(matchGroups.configId, configId))).map((x) => [x.id, x]));
    const itemMap = async (configId: string) => new Map((await db.select({ id: reconItems.id, status: reconItems.status, reason: reconItems.breakReason, res: reconItems.resolution, at: reconItems.stateAt, by: reconItems.breakRunId })
      .from(reconItems).where(eq(reconItems.configId, configId))).map((x) => [x.id, x]));
    const deleteAtSource = (refs: string[]) => db.update(records).set({ supersededBy: Bun.randomUUIDv7() }).where(inArray(records.extRef, refs));

    it("a deleted record undoes a match made by hand and a forced one (kind manual, FORCE_MATCHED, approved): named in the run log; members unmatch again, the deleted item closed", async () => {
      const { r, id, groups } = await setup([{ n: 1 }, { n: 2, res: "FORCE_MATCHED" }]);
      const forced = request(r, id("P2"), [id("Q2")], "force_match", "approved");
      await db.insert(approvalRequests).values(forced);
      await deleteAtSource(["P1", "P2"]);
      const x = await run(r);
      const g = await groupsOf2(r.configId);
      expect([1, 2].map((n) => g.get(groups[n]!))).toEqual([1, 2].map((n) => ({ id: groups[n]!, by: x.runId, why: "source_deleted" })));
      const it = await itemMap(r.configId);
      for (const ref of ["P1", "P2"]) expect(it.get(id(ref))).toMatchObject({ status: "closed", reason: "Source row deleted", res: null });
      // the other member is an unmatch again with its reason (in the queue; the passes pool it), its state time written
      for (const ref of ["Q1", "Q2"]) expect(it.get(id(ref))).toMatchObject({ status: "break", reason: "No counterpart", res: null });
      expect(it.get(id("Q1"))!.at).not.toBeNull();
      // the approved force match stays as decided (its history), as after an approved undo
      expect((await db.select({ s: approvalRequests.status }).from(approvalRequests).where(eq(approvalRequests.id, forced.id)))[0]!.s).toBe("approved");
      expect(x.counters.byHand).toMatchObject({ reversed: 2, keptDeleted: 0, changed: 0 });
      expect(x.counters.byHand!.reversedGroups.map((h) => [h.groupId, h.ref, h.itemId]).sort()).toEqual([[groups[1]!, "Q1", id("Q1")], [groups[2]!, "Q2", id("Q2")]].sort());
    });

    it("kept and reported with why: a member on a signed-off day, a pending request, an action being sent, one in a posting group being sent, one sent", async () => {
      const { r, id, groups } = await setup([{ n: 1, date: D1 }, { n: 2 }, { n: 3 }, { n: 4 }, { n: 5, res: "FORCE_MATCHED" }, { n: 6, res: "FORCE_MATCHED" }, { n: 7 }]);
      await db.insert(reconDays).values({ spaceId: A, configId: r.configId, businessDate: D1, status: "signed", signedAt: new Date() });
      const pending = request(r, id("P2"), [id("Q2")], "unmatch", "pending"), forced = request(r, id("P5"), [id("Q5")], "force_match", "approved");
      const sent = request(r, id("P3"), [id("Q3")], "force_match", "approved");
      await db.insert(approvalRequests).values([pending, forced, sent]);
      const runRow = (o: Partial<typeof actionRuns.$inferInsert> & { status: string }): typeof actionRuns.$inferInsert => ({ id: Bun.randomUUIDv7(), spaceId: A, configVersionId: r.versionId, actionIndex: 0, actionName: "Post", kind: "posting", event: "approved", seq: 0, ...o });
      // P3: the force match's posting still queued
      await db.insert(actionRuns).values(runRow({ requestId: sent.id, itemId: id("P3"), status: "queued" }));
      // Q4: in a posting group whose run (group_id, no request) is being sent
      const pg = Bun.randomUUIDv7();
      await db.insert(postingGroups).values({ id: pg, spaceId: A, configId: r.configId, configVersionId: r.versionId, change: "force_match", actionIndex: 0, variantIndex: 0, actionName: "Post", variantName: "Daily", keys: [], keyText: "", currency: "IDR", period: D, at: "day_close", status: "closed" });
      await db.insert(postingGroupItems).values({ groupId: pg, spaceId: A, requestId: forced.id, actionIndex: 0, itemId: id("Q4"), ref: "Q4", amountMinor: 4n });
      await db.insert(actionRuns).values(runRow({ groupId: pg, status: "sending" }));
      // P5: its gap posting already sent
      await db.insert(actionRuns).values(runRow({ requestId: forced.id, itemId: null, status: "posted" }));
      // P6: the force match's own gap posting failed (nothing booked) and a notification was sent: nothing holds it
      const made = request(r, id("P6"), [id("Q6")], "force_match", "approved");
      await db.insert(approvalRequests).values(made);
      await db.insert(actionRuns).values([runRow({ requestId: made.id, itemId: null, status: "failed" }), runRow({ requestId: made.id, itemId: null, kind: "notify", status: "posted", seq: 1, actionIndex: 1 })]);
      // P7's match no longer whole: one member isn't matched any more
      await db.update(reconItems).set({ status: "break" }).where(eq(reconItems.id, id("Q7")));
      await deleteAtSource(["P1", "P2", "P3", "P4", "P5", "P6", "P7"]);
      const x = await run(r);
      const after = await groupsOf2(r.configId);
      expect([1, 2, 3, 4, 5, 7].every((n) => after.get(groups[n]!)!.by === null)).toBe(true);
      expect(after.get(groups[6]!)!.why).toBe("source_deleted");
      expect(x.counters.byHand).toMatchObject({ reversed: 1, keptDeleted: 6 });
      expect(Object.fromEntries(x.counters.byHand!.keptDeletedGroups.map((k) => [k.groupId, k.reason]))).toEqual({
        [groups[1]!]: "signed_off", [groups[2]!]: "pending_request", [groups[3]!]: "action_in_flight", [groups[4]!]: "action_in_flight", [groups[5]!]: "posting_sent", [groups[7]!]: "not_whole",
      });
      const it = await itemMap(r.configId);
      for (const n of [1, 2, 3, 4, 5]) for (const s of ["P", "Q"]) expect(it.get(id(`${s}${n}`))!.status).toBe("matched");
    });

    it("a match spanning dates: its members outside the run's window are unmatch again (one that never broke: \"No counterpart\" of the run), never left open", async () => {
      const [sa, sb] = [await source(A, voiding()), await source(A, plainSource())];
      await put(sa, [{ ref: "P1", amount: 1n, date: D1 }]);
      await put(sb, [{ ref: "Q1", amount: 1n }, { ref: "Q2", amount: 2n }]);
      await db.update(records).set({ naturalKey: sql`${records.extRef}` }).where(eq(records.sourceId, sa.sourceId));
      const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact(), 0));
      await run(r, D, D1);
      const items = await itemsOf(r.configId);
      const id = (ref: string) => items.find((i) => i.ref === ref)!.id;
      const g = Bun.randomUUIDv7();
      await db.insert(matchGroups).values({ id: g, spaceId: A, configId: r.configId, configVersionId: r.versionId, runId: null, passNo: 0, kind: "manual", businessDate: D1, evidence: {} });
      await db.insert(matchMembers).values([{ groupId: g, spaceId: A, itemId: id("P1"), side: "a" }, { groupId: g, spaceId: A, itemId: id("Q1"), side: "b" }, { groupId: g, spaceId: A, itemId: id("Q2"), side: "b" }]);
      await db.update(reconItems).set({ status: "matched", breakState: "resolved", resolution: "MATCHED_MANUAL" }).where(eq(reconItems.configId, r.configId));
      await db.update(reconItems).set({ breakReason: null }).where(eq(reconItems.id, id("Q1")));
      const firstRun = (await db.select({ by: reconItems.breakRunId }).from(reconItems).where(eq(reconItems.id, id("Q2"))))[0]!.by;
      await deleteAtSource(["P1"]);
      // a run of D1 alone (carry over 0): Q1 and Q2 on D are outside its window, no later run reads D
      const x = await run(r, D1, D1);
      expect((await groupsOf2(r.configId)).get(g)!.why).toBe("source_deleted");
      const it = await itemMap(r.configId);
      expect(it.get(id("P1"))).toMatchObject({ status: "closed", reason: "Source row deleted" });
      expect(it.get(id("Q1"))).toMatchObject({ status: "break", reason: "No counterpart", res: null, by: x.runId });
      expect(it.get(id("Q2"))).toMatchObject({ status: "break", reason: "No counterpart", res: null, by: firstRun });
    });

    it("a changed record keeps the match made by hand and counts it once in the run log, with a member to open", async () => {
      const { sa, r, id, groups } = await setup([{ n: 5 }]);
      const [old] = await db.select().from(records).where(eq(records.extRef, "P5"));
      const [fresh] = await put(sa, [{ ref: "P5", amount: 6n }]);
      await db.update(records).set({ naturalKey: "P5" }).where(eq(records.id, fresh!));
      await db.update(records).set({ supersededBy: fresh! }).where(eq(records.id, old!.id));
      const x = await run(r);
      expect(x.counters.byHand).toMatchObject({ reversed: 0, changed: 1, groups: [{ groupId: groups[5]!, businessDate: D, itemId: id("P5"), ref: "P5" }] });
      expect([...(await groupsOf2(r.configId)).values()].every((g) => g.by === null)).toBe(true);
      // the next run doesn't report the same change again; a later change is reported again
      expect((await run(r)).counters.byHand).toBeUndefined();
      const [later] = await put(sa, [{ ref: "P5", amount: 7n }]);
      await db.update(records).set({ naturalKey: "P5" }).where(eq(records.id, later!));
      await db.update(records).set({ supersededBy: later! }).where(eq(records.id, fresh!));
      expect((await run(r)).counters.byHand).toMatchObject({ changed: 1 });
    });

    it("a change on a date a run doesn't read is reported by the next run reading that date (marks per business date)", async () => {
      const { sa, r, groups } = await setup([{ n: 5 }], 0);
      const [old] = await db.select().from(records).where(eq(records.extRef, "P5"));
      const [fresh] = await put(sa, [{ ref: "P5", amount: 6n }]);
      await db.update(records).set({ naturalKey: "P5" }).where(eq(records.id, fresh!));
      await db.update(records).set({ supersededBy: fresh! }).where(eq(records.id, old!.id));
      // a run of the 3rd alone (carry over 0) reads newer records of the 3rd only
      expect((await run(r, D1, D1)).counters.byHand).toBeUndefined();
      expect((await run(r, D, D)).counters.byHand).toMatchObject({ changed: 1, groups: [{ groupId: groups[5]! }] });
      expect((await run(r, D, D)).counters.byHand).toBeUndefined();
    });

    it("a source that doesn't delete rows never undoes a match made by hand", async () => {
      const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
      const [p] = await put(sa, [{ ref: "P", amount: 1n }]);
      await put(sb, [{ ref: "Q", amount: 1n }]);
      const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact()));
      await runRecon(probe, { ...r, mode: "manual", from: D });
      const items = await itemsOf(r.configId);
      const g = Bun.randomUUIDv7();
      await db.insert(matchGroups).values({ id: g, spaceId: A, configId: r.configId, configVersionId: r.versionId, runId: null, passNo: 0, kind: "manual", businessDate: D, evidence: {} });
      await db.insert(matchMembers).values(items.map((i) => ({ groupId: g, spaceId: A, itemId: i.id, side: i.side })));
      await db.update(reconItems).set({ status: "matched", resolution: "MATCHED_MANUAL", breakState: "resolved" }).where(eq(reconItems.configId, r.configId));
      await db.update(records).set({ naturalKey: "P", supersededBy: Bun.randomUUIDv7() }).where(eq(records.id, p!));
      const x = await runRecon(probe, { ...r, mode: "manual", from: D });
      expect((await groupsOf2(r.configId)).get(g)!.by).toBeNull();
      expect(x.counters.byHand).toBeUndefined();
    });
  });

  it("a signed-off day keeps what a replaced record holds: its automatic match and its unmatch item stay, counted; an open day as before", async () => {
    const [sa, sb] = [await source(A, { ...plainSource(), mutable: true, key_fields: ["ref"] } as SourceSpec), await source(A, plainSource())];
    const rows = [{ ref: "M", amount: 1n }, { ref: "U", amount: 2n }];
    const olds = await put(sa, [...rows, ...rows.map((x) => ({ ...x, date: D1 }))]);
    await put(sb, [{ ref: "M", amount: 1n }, { ref: "M", amount: 1n, date: D1 }]);
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, exact(), 0));
    await runRecon(probe, { ...r, mode: "manual", from: D, to: D1 });
    await db.insert(reconDays).values({ spaceId: A, configId: r.configId, businessDate: D, status: "signed", signedAt: new Date() });
    // every side-A record replaced by a new version (a mutable source)
    const fresh = await put(sa, [...rows, ...rows.map((x) => ({ ...x, date: D1 }))]);
    for (const [i, o] of olds.entries()) await db.update(records).set({ supersededBy: fresh[i]! }).where(eq(records.id, o));
    const x = await runRecon(probe, { ...r, mode: "manual", from: D, to: D1 });
    const groups = await db.select({ d: matchGroups.businessDate, by: matchGroups.reversedBy }).from(matchGroups).where(eq(matchGroups.configId, r.configId));
    // D signed off: its match stands; D1: reversed (and paired again with the new record)
    expect(groups.filter((g) => g.d === D).map((g) => g.by)).toEqual([null]);
    expect(groups.some((g) => g.d === D1 && g.by === x.runId)).toBe(true);
    // the items of the replaced records: on D as they were, on D1 closed "Source row replaced"
    const of = async (rec: string) => (await db.select({ s: reconItems.status, why: reconItems.breakReason }).from(reconItems)
      .where(and(eq(reconItems.configId, r.configId), eq(reconItems.recordId, rec))))[0];
    expect(await of(olds[0]!)).toEqual({ s: "matched", why: null });
    expect(await of(olds[1]!)).toEqual({ s: "break", why: "No counterpart" });
    expect(await of(olds[3]!)).toEqual({ s: "closed", why: "Source row replaced" });
    expect(x.counters.signedOffKept).toBe(2);
  });

  it("empty text never matches through eq_normalized or contains", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    await put(sa, [{ ref: " - ", acct: "x" }, { ref: "ABC", acct: "" }]);
    await put(sb, [{ ref: "--", acct: "" }, { ref: "ZABCZ", acct: "y" }]);
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, [
      { no: 1, name: "Norm", cardinality: "1:1", blocking: [], accept: "auto", on_ambiguous: "break", predicates: [{ op: "eq_normalized", field: "ext_ref" }] },
      { no: 2, name: "Contains", cardinality: "1:1", blocking: [], accept: "auto", on_ambiguous: "break", predicates: [{ op: "contains", field: "account_ref" }] },
    ]));
    expect((await runRecon(probe, { ...r, mode: "manual", from: D })).counters.passes).toMatchObject({ 1: { matched: 0, suggested: 0, broken: 0 }, 2: { matched: 0, suggested: 0, broken: 0 } });
  });

  it("a pass that fails rolls back alone (intake stays: it commits first) and marks the run failed with a sentence", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    await put(sa, [{ ref: "W", attrs: { when: "not a date" } }]);
    await put(sb, [{ ref: "W", attrs: { when: "2026-11-02" } }]);
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, [
      { no: 1, name: "When", cardinality: "1:1", blocking: ["ext_ref"], accept: "auto", on_ambiguous: "break", predicates: [{ op: "date_window", field: "attrs.when", days: 1 }] },
    ]));
    const e = await runRecon(probe, { ...r, mode: "manual", from: D }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    const [run] = await db.select().from(reconRuns).where(eq(reconRuns.configId, r.configId));
    expect([run!.status, run!.error, run!.finishedAt !== null]).toEqual(["failed", "The run stopped on an internal error. Run it again; if it fails again, tell your admin.", true]);
    // the intake committed before the passes (statistics in between); the failed pass wrote nothing: no group, both open
    expect((await itemsOf(r.configId)).map((i) => [i.side, i.status])).toEqual([["a", "open"], ["b", "open"]]);
    expect(await db.select().from(matchGroups).where(eq(matchGroups.configId, r.configId))).toEqual([]);
    expect(run!.doneThrough).toBeNull();
  });

  it("refuses a range past 31 days or backwards, and marks a run that fails", async () => {
    const [sa, sb] = [await source(A, plainSource()), await source(A, plainSource())];
    const r = await recon(A, spec(sa.sourceId, sb.sourceId, [gateSpec("", "").passes[0]]));
    const long = await runRecon(probe, { ...r, mode: "manual", from: "2026-11-01", to: "2026-12-02" }).catch((x: unknown) => x);
    expect((long as Error).message).toBe("A run covers at most 31 business dates.");
    const back = await runRecon(probe, { ...r, mode: "manual", from: D1, to: D }).catch((x: unknown) => x);
    expect((back as Error).message).toBe("Pick a business date range that starts on or before its end.");
    expect(await db.select().from(reconRuns)).toEqual([]);
  });
});

beforeAll(async () => {
  probe = await appRoleDb();
  ({ sql: src, secret } = await sourceDb());
});
afterAll(async () => {
  await probe.$client.close();
  await src.close();
});
