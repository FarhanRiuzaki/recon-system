// The sources' schedule minute (owner, 9 Dec: When to read typed as a recon's schedule), run by hand at a chosen `now`
// on the test's own pool (it writes pg-boss jobs):
// - a pulled or folder source is queued once per slot of its window, from, from + every, … through to; a slot missed
//   is still due on the next minute within the window, never twice, and nothing outside it;
// - a source the schedule sees first starts at its current slot without a read;
// - a paused source, a snapshot source and a source of an archived space are left alone;
// - at the worker's start the per-source crons of before go, a snapshot's stays.
import { beforeEach, describe, expect, it } from "bun:test";
import type { SourceSpec } from "@starterkit/shared/contracts/sources";
import type { ReadWhen } from "@starterkit/shared/sources";
import { eq } from "drizzle-orm";
import { truncateAll } from "../../../../../test/helpers/db";
import { db } from "../../../../kernel/db";
import { QUEUES, scheduleEvery, scheduleKeys, unschedule } from "../../../../kernel/jobs";
import { sources, sourceVersions } from "../../../sources";
import { spaces } from "../../../spaces";
import { dispatchSources, dropSourceCrons } from "../../schedule";
import { sourceCursors } from "../../schema";
import { ksei } from "../unit/fixtures";

const A = Bun.randomUUIDv7();
const at = (hhmm: string) => new Date(`2026-12-10T${hhmm}:00+07:00`);
const folder = (when?: ReadWhen): SourceSpec => {
  const s = ksei();
  return { ...s, input: { ...(s.input as Extract<SourceSpec["input"], { kind: "file_inbox" }>), ...(when ? { when } : {}) } };
};
const snapshot = (): SourceSpec => ({ ...ksei(), input: { kind: "db_snapshot", query: "select 1 where :business_date is not null", schedule: "0 6 * * *" } } as SourceSpec);

async function source(spec: SourceSpec, o: { spaceId?: string; status?: "active" | "paused" } = {}): Promise<string> {
  const id = Bun.randomUUIDv7(), spaceId = o.spaceId ?? A;
  await db.insert(sources).values({ id, spaceId, code: `s-${id.slice(-12)}`, name: "S", kind: spec.input.kind, status: o.status ?? "active" });
  await db.insert(sourceVersions).values({ id: Bun.randomUUIDv7(), spaceId, sourceId: id, version: 1, status: "published", spec, specHash: "h", makerId: A, publishedAt: new Date() });
  return id;
}
const slotOf = async (id: string) => (await db.select({ at: sourceCursors.scheduledAt }).from(sourceCursors).where(eq(sourceCursors.sourceId, id)))[0]?.at ?? null;

beforeEach(async () => {
  await truncateAll();
  await db.insert(spaces).values({ id: A, code: "a", name: "A" });
  for (const k of await scheduleKeys(QUEUES.ingestPull)) await unschedule(QUEUES.ingestPull, k);
});

describe("the sources' schedule minute (dispatchSources)", () => {
  it("every 45 minutes from 04:15 through 09:45: once per slot, a missed slot on the next minute, nothing outside", async () => {
    const id = await source(folder({ every_minutes: 45, between: { from: "04:15", to: "09:45" } }));
    expect(await dispatchSources(db, at("03:59"))).toEqual([]);
    expect(await slotOf(id)).toBeNull();
    // seen first at 04:20: it starts at its slot (04:15) without a read
    expect(await dispatchSources(db, at("04:20"))).toEqual([]);
    expect(await slotOf(id)).toEqual(at("04:15"));
    expect(await dispatchSources(db, at("04:59"))).toEqual([]);
    expect(await dispatchSources(db, at("05:00"))).toEqual([id]);
    expect(await slotOf(id)).toEqual(at("05:00"));
    expect(await dispatchSources(db, at("05:01"))).toEqual([]);
    // the worker was down at 05:45: read at 05:52, once
    expect(await dispatchSources(db, at("05:52"))).toEqual([id]);
    expect(await dispatchSources(db, at("05:53"))).toEqual([]);
    expect(await slotOf(id)).toEqual(at("05:45"));
    expect(await dispatchSources(db, at("09:30"))).toEqual([id]);
    expect(await dispatchSources(db, at("09:46"))).toEqual([]);
    expect(await slotOf(id)).toEqual(at("09:30"));
  });

  it("all day every minute when When to read is left out; a window past midnight wraps", async () => {
    const all = await source(folder());
    const night = await source(folder({ every_minutes: 60, between: { from: "22:00", to: "02:00" } }));
    await dispatchSources(db, at("01:10"));
    expect(await dispatchSources(db, at("01:11"))).toEqual([all]);
    expect((await dispatchSources(db, at("02:00"))).sort()).toEqual([all, night].sort());
    expect(await dispatchSources(db, at("03:00"))).toEqual([all]);
  });

  it("leaves a paused source, a snapshot source and a source of an archived space alone", async () => {
    const gone = Bun.randomUUIDv7();
    await db.insert(spaces).values({ id: gone, code: "g", name: "G", status: "archived" });
    const ids = [await source(folder(), { status: "paused" }), await source(snapshot()), await source(folder(), { spaceId: gone })];
    await dispatchSources(db, at("06:00"));
    expect(await dispatchSources(db, at("06:01"))).toEqual([]);
    for (const id of ids) expect(await slotOf(id)).toBeNull();
  });
});

describe("dropSourceCrons", () => {
  it("drops the cron of a pulled or folder source and of a source no longer there, keeps a snapshot's", async () => {
    const [f, s] = [await source(folder({ every_minutes: 30 })), await source(snapshot())];
    const deleted = Bun.randomUUIDv7();
    for (const k of [f, s, deleted]) await scheduleEvery(QUEUES.ingestPull, k, "*/30 * * * *", { spaceId: A, sourceId: k });
    expect((await dropSourceCrons(db)).sort()).toEqual([f, deleted].sort());
    expect(await scheduleKeys(QUEUES.ingestPull)).toEqual([s]);
  });
});
