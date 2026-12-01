// Intake (spec §9 run tick, step 2): the current records of a side's source in the window that pass the side's filters
// become open items of the config, once per (config, record) (live) or per (simulation, record): a step sent again adds
// nothing. Reads `records` only (the engine never writes it, so source_day_counts stays the ingest's alone).
import type { Filter } from "@starterkit/shared/contracts/recon";
import { type SQL, sql } from "drizzle-orm";
import { approvalRequests } from "../../approvals";
import { rawRows, records } from "../../ingest";
import { actionRuns, postingGroupItems, postingGroups } from "../../integrations";
import { matchGroups, matchMembers, reconDays, reconItems } from "../schema";
import { datesOf, filterSql, type StepCtx } from "./pass";

/**
 * One chunk of side `s`'s intake of business date `date`: its records with seq past `after` (records.seq), at most
 * `limit` in seq order (the index records_source_seq), and of those the current ones that pass the side's filters and
 * have no item yet become open items. Answers the items inserted (`n`), the records read (`scanned`; fewer than `limit`
 * = the date is read through) and the last seq read (`last`, null when none): the next chunk, and a live intake's mark,
 * goes on from there, so a tick reads what arrived since, never the day again (REC-P1). A record with an item already
 * is skipped by NOT EXISTS, not by ON CONFLICT: that would wait on an item an operator holds (A1).
 */
export function intakeSql(c: StepCtx, s: 0 | 1, filters: readonly Filter[], date: string, after: number, limit: number): SQL {
  const side = c.sides[s];
  const ok = [c.current, ...filters.map((f) => filterSql(side, f))];
  return sql`with cand as materialized (select ${records.id} as id, ${records.businessDate} as bd, ${records.seq} as seq, (${sql.join(ok, sql` and `)}) as ok
      from ${records} where ${records.spaceId} = ${side.sourceSpaceId} and ${records.sourceId} = ${side.sourceId} and ${records.businessDate} = ${date}::date
        and ${records.seq} > ${after} order by ${records.seq} limit ${limit}),
  ins as (insert into ${reconItems} (id, space_id, config_id, record_id, side, business_date, sim_run_id)
    select uuidv7(), ${c.spaceId}::uuid, ${c.configId}::uuid, cand.id, ${side.key}::text, cand.bd, ${c.simRunId}::uuid from cand
    where cand.ok and not exists (select 1 from ${reconItems} x where x.space_id = ${c.spaceId} and x.config_id = ${c.configId} and x.record_id = cand.id
        and x.business_date = cand.bd and ${c.simRunId === null ? sql`x.sim_run_id is null` : sql`x.sim_run_id = ${c.simRunId}`})
    on conflict do nothing returning 1)
  select (select count(*) from ins)::int as n, (select count(*) from cand)::int as scanned, (select max(seq) from cand)::text as last`;
}

/** Why the engine reverses a group: a member's record was replaced by its mutable source (spec §8, REC-FUT-15). */
export const SOURCE_CHANGED = "source_changed";

/**
 * Whether business date `bd` of the config is signed off (a live step only: a simulation's items are never signed
 * off). A signed-off day is frozen (owner, 30 Nov: going forward, nothing reverses or closes its items).
 */
const signedOff = (c: StepCtx, bd: SQL): SQL => (c.simRunId !== null ? sql`false`
  : sql`exists (select 1 from ${reconDays} d where d.space_id = ${c.spaceId} and d.config_id = ${c.configId} and d.business_date = ${bd} and d.signed_at is not null)`);

/**
 * Reverses the engine's groups (auto, suggested; not a person's manual or forced match) in the window that hold an item
 * of side `s` whose record no longer counts (a mutable source replaced the row, or its snapshot is no longer active):
 * the group gets reversed_by = this run, reverse_reason source_changed and reversed_at, and every member item goes back
 * to open (version + 1; a late-data break it had resolved is unresolved again), so the record's new version can pair again; the replaced member then closes
 * (closeReplacedSql). A group is reversed only when this statement locks all its items at the status and version read
 * (A1): one an operator holds waits for the next run. A group with a member on a signed-off day stays as it is (owner,
 * 30 Nov), read only for the few groups whose record no longer counts, so a source that never replaces records pays
 * nothing more (a run's end counts what stayed: signedOffKeptSql). Answers { n } groups reversed.
 */
export function reverseReplacedSql(c: StepCtx, s: 0 | 1): SQL {
  const side = c.sides[s];
  const live = (a: string) => (c.simRunId === null ? sql.raw(`${a}.sim_run_id is null`) : sql`${sql.raw(a)}.sim_run_id = ${c.simRunId}`);
  return sql`with cand as materialized (select m.group_id as id, i.id as item, i.business_date as bd from ${reconItems} i
      join ${matchMembers} m on m.space_id = i.space_id and m.item_id = i.id
      join ${matchGroups} g on g.space_id = m.space_id and g.id = m.group_id
      where i.space_id = ${c.spaceId} and i.config_id = ${c.configId} and i.side = ${side.key} and i.status in ('matched', 'suggested')
        and ${live("i")} and i.business_date between ${c.lo}::date and ${c.hi}::date
        and g.reversed_by is null and g.kind in ('auto', 'suggested') and ${live("g")}
        and not exists (select 1 from ${records} where ${records.spaceId} = ${side.sourceSpaceId} and ${records.sourceId} = ${side.sourceId}
          and ${records.id} = i.record_id and ${records.businessDate} = i.business_date and ${c.current})),
  held as materialized (select distinct x.id from cand x join ${matchMembers} m on m.space_id = ${c.spaceId} and m.group_id = x.id
      join ${reconItems} i on i.space_id = m.space_id and i.id = m.item_id where ${signedOff(c, sql`i.business_date`)}),
  gone as materialized (select distinct id from cand where id not in (select id from held)),
  lk as materialized (select i.id, i.version as v, i.status as st, i.business_date as bd, m.group_id as gid from ${reconItems} i
      join ${matchMembers} m on m.space_id = i.space_id and m.item_id = i.id
      where m.space_id = ${c.spaceId} and m.group_id in (select id from gone) and i.config_id = ${c.configId} and i.status in ('matched', 'suggested')
      for update of i skip locked),
  whole as (select lk.gid from lk group by lk.gid
      having count(*) = (select count(*) from ${matchMembers} mm where mm.space_id = ${c.spaceId} and mm.group_id = lk.gid)),
  rg as (update ${matchGroups} g set reversed_by = ${c.runId}::uuid, reverse_reason = ${SOURCE_CHANGED}, reversed_at = now()
      where g.space_id = ${c.spaceId} and g.id in (select gid from whole) and g.reversed_by is null returning g.id),
  up as (update ${reconItems} i set status = 'open', resolution = null, version = i.version + 1,
      break_state = case when i.break_state = 'resolved' then null else i.break_state end
      from lk where i.space_id = ${c.spaceId} and i.id = lk.id and i.business_date = lk.bd and i.status = lk.st and i.version = lk.v
        and lk.gid in (select id from rg) returning i.business_date as bd)
  select (select count(*) from rg)::int as n, (select count(*) from up)::int as items, ${datesOf("up")}`;
}

/**
 * Closes side `s`'s open, not_required (DEC-055) and unmatch items (DEC-064: a run's end makes unpaired items unmatch at
 * once; one waiting for a decision stays) of the window whose record no longer counts (a mutable source replaced the row, or its
 * snapshot is no longer active): status closed, reason "Source row replaced" ("Source row deleted" when the source deleted
 * the row: no record of its key counts), so they never wait or count as open. An item on a signed-off day stays as it
 * is (owner, 30 Nov; checked for those items only). Only items this statement locks (A1). A matched or suggested group
 * with a replaced record was reversed just before (reverseReplacedSql), so its replaced member is open here and closes
 * too. Answers { n } closed (a run's end counts what stayed: signedOffKeptSql).
 */
export function closeReplacedSql(c: StepCtx, s: 0 | 1): SQL {
  const side = c.sides[s];
  const status = sql`(i.status in ('open', 'not_required') or (i.status = 'break' and i.break_state is distinct from 'pending_approval'))`;
  return sql`with c0 as materialized (select i.id, i.business_date as bd from ${reconItems} i
      where i.space_id = ${c.spaceId} and i.config_id = ${c.configId} and i.side = ${side.key} and ${status}
        and ${c.simRunId === null ? sql`i.sim_run_id is null` : sql`i.sim_run_id = ${c.simRunId}`}
        and i.business_date between ${c.lo}::date and ${c.hi}::date
        and not exists (select 1 from ${records} where ${records.spaceId} = ${side.sourceSpaceId} and ${records.sourceId} = ${side.sourceId}
          and ${records.id} = i.record_id and ${records.businessDate} = i.business_date and ${c.current})),
  c1 as materialized (select c0.id, c0.bd, ${signedOff(c, sql`c0.bd`)} as frozen from c0),
  t as (select i.id, i.version as v, i.business_date as bd, i.record_id as rec from ${reconItems} i join c1 on i.id = c1.id and i.business_date = c1.bd
      where i.space_id = ${c.spaceId} and not c1.frozen and ${status}
      for update of i skip locked),
  up as (update ${reconItems} i set status = 'closed', version = i.version + 1,
      break_reason = case when ${deletedAtSource(side, sql`x.rec`, sql`x.bd`)} then ${goneReason(side, sql`x.rec`, sql`x.bd`)} else ${REPLACED} end
      from t x where i.space_id = ${c.spaceId} and i.id = x.id and i.business_date = x.bd and i.status in ('open', 'not_required', 'break') and i.version = x.v returning i.business_date as bd)
  select (select count(*) from up)::int as n, ${datesOf("up")}`;
}
/** The reason an item closes when its record no longer counts. */
export const REPLACED = "Source row replaced";
/** The reason an item closes when its mutable source deleted the row (the spec's `deleted_when`): no record of its key counts. */
export const DELETED = "Source row deleted";
/**
 * The reason an item closes when its mutable source's row, read again, no longer passes the source's conditions or a
 * required lookup (owner, 2 Dec): the source voided its record as a deletion does, with a tombstone saying so.
 */
export const LEFT_OUT = "Source row no longer passes the source's conditions";

/**
 * Why record `rec` (of `bd`, side `side`) no longer counts when deletedAtSource says no record of its key does: left out
 * by the source's conditions when the raw row that voided it says so (raw_rows.void_reason), else deleted at the source.
 */
function goneReason(side: StepCtx["sides"][0], rec: SQL, bd: SQL): SQL {
  return sql`case when exists (select 1 from ${records} r join ${rawRows} t on t.space_id = r.space_id and t.id = r.superseded_by and t.business_date = r.business_date
      where r.space_id = ${side.sourceSpaceId} and r.source_id = ${side.sourceId} and r.id = ${rec} and r.business_date = ${bd} and t.void_reason = 'conditions')
    then ${LEFT_OUT} else ${DELETED} end`;
}

/**
 * Whether record `rec` of business date `bd` of side `side`'s source was deleted at the source: a mutable source
 * replaced or voided it (`superseded_by`) and no record of its natural key counts any more (records_current_key).
 */
function deletedAtSource(side: StepCtx["sides"][0], rec: SQL, bd: SQL): SQL {
  return sql`exists (select 1 from ${records} r where r.space_id = ${side.sourceSpaceId} and r.source_id = ${side.sourceId} and r.id = ${rec} and r.business_date = ${bd}
    and r.superseded_by is not null and r.natural_key is not null
    and not exists (select 1 from ${records} n where n.space_id = r.space_id and n.source_id = r.source_id and n.natural_key = r.natural_key and n.superseded_by is null))`;
}

/** Why the engine reverses a match made by hand or forced: a member's record was deleted at the source (owner, 30 Nov). */
export const SOURCE_DELETED = "source_deleted";
/**
 * Why a match made by hand or forced that holds a record deleted at the source is kept (owner, 30 Nov), in the order
 * they are checked: a member's business date is signed off (frozen); a member is no longer matched (the match isn't
 * whole: reported, never undone by the run); an approval request on a member waits for its decision; a posting of a
 * member is being sent (queued, sending, or waiting in an open posting group); a posting of a member was sent or its
 * outcome is unknown (the money moved, or may have; a person decides).
 */
export const KEPT_REASONS = ["signed_off", "not_whole", "pending_request", "action_in_flight", "posting_sent"] as const;
export type KeptReason = (typeof KEPT_REASONS)[number];

/** A config's live, person-made groups not reversed (manual; force is the older kind of a forced match). */
type Keyed = { spaceId: string; configId: string };
const byHand = (k: Keyed, g: string) => sql.raw(`${g}.sim_run_id is null and ${g}.reversed_by is null and ${g}.kind in ('manual', 'force')`);

/**
 * Why a group whose members are `ids` (uuid[]) on dates `bds` (date[]) is kept (KEPT_REASONS but not_whole), or null.
 * Only postings count (action kind posting; a notification moves nothing). A member's postings are found by its item
 * (a run per item), by a request naming it (a run for the whole request) and by the posting groups it joined (a
 * group's run has no request). Sent: posted, failed or timeout (the owner's rule: the outcome may be money that moved),
 * except for the approved force match that made the group: its own posting counts only when it posted or timed out
 * (its gap is booked, or may be); a failed one booked nothing, so undoing the match leaves nothing behind.
 */
function keptReason(k: Keyed, ids: SQL, bds: SQL): SQL {
  const names = sql`(r.item_id = any(${ids}) or r.item_ids && ${ids})`;
  const asked = sql`select r.id from ${approvalRequests} r where r.space_id = ${k.spaceId} and r.config_id = ${k.configId} and ${names}`;
  const making = sql`select r.id from ${approvalRequests} r where r.space_id = ${k.spaceId} and r.config_id = ${k.configId} and r.kind = 'force_match' and r.status = 'approved' and ${names}`;
  const ofMembers = sql`(a.item_id = any(${ids}) or a.request_id in (${asked})
        or a.group_id in (select p.group_id from ${postingGroupItems} p where p.space_id = ${k.spaceId} and p.item_id = any(${ids})))`;
  const ofMaking = sql`(a.request_id in (${making}) or a.group_id in (select p.group_id from ${postingGroupItems} p where p.space_id = ${k.spaceId} and p.request_id in (${making})))`;
  const postings = (cond: SQL) => sql`exists (select 1 from ${actionRuns} a where a.space_id = ${k.spaceId} and a.kind = 'posting' and ${ofMembers} and ${cond})`;
  return sql`case
    when exists (select 1 from ${reconDays} d where d.space_id = ${k.spaceId} and d.config_id = ${k.configId} and d.business_date = any(${bds}) and d.signed_at is not null) then 'signed_off'
    when exists (select 1 from ${approvalRequests} r where r.space_id = ${k.spaceId} and r.config_id = ${k.configId} and r.status = 'pending' and ${names}) then 'pending_request'
    when ${postings(sql`a.status in ('queued', 'sending')`)} or exists (select 1 from ${postingGroupItems} p join ${postingGroups} pg on pg.id = p.group_id
      where p.space_id = ${k.spaceId} and p.item_id = any(${ids}) and pg.status = 'open') then 'action_in_flight'
    when ${postings(sql`(a.status in ('posted', 'timeout') or (a.status = 'failed' and not ${ofMaking}))`)} then 'posting_sent' end`;
}

/** Why member `m`'s record no longer counts (goneReason), on its side. */
const memberGoneReason = (sides: StepCtx["sides"], m: string) => sql`(case when ${sql.raw(m)}.side = 'a' then ${goneReason(sides[0], sql.raw(`${m}.rec`), sql.raw(`${m}.bd`))}
  else ${goneReason(sides[1], sql.raw(`${m}.rec`), sql.raw(`${m}.bd`))} end)`;

/** Whether member `m` (its side, record and date) holds a record deleted at the source, on either side. */
const memberDeleted = (sides: StepCtx["sides"], m: string) => sql`((${sql.raw(m)}.side = 'a' and ${deletedAtSource(sides[0], sql.raw(`${m}.rec`), sql.raw(`${m}.bd`))})
  or (${sql.raw(m)}.side = 'b' and ${deletedAtSource(sides[1], sql.raw(`${m}.rec`), sql.raw(`${m}.bd`))}))`;

/**
 * The first of two statements that reverse the matches made by hand or forced holding a record deleted at the source
 * (owner, 30 Nov): the live person-made groups dated in the window (a group is dated by its latest member, so a run
 * of that date finds it, wherever its other members are), from the few such groups (match_groups_days), that hold a
 * member on either side whose record no longer counts under any version of its key (deletedAtSource); every member
 * item of each locked (A1: skip locked; a group not locked whole waits for a later run). Answers the groups locked
 * whole (`ids`). The second statement (reverseDeletedByHandSql) decides on a fresh snapshot, so an approval request
 * committed before this lock is seen there, and one asked after it waits on the lock (requestChange locks every member).
 */
export function lockDeletedByHandSql(c: StepCtx): SQL {
  return sql`with grp as materialized (select g.id, g.business_date as gbd from ${matchGroups} g
      where g.space_id = ${c.spaceId} and g.config_id = ${c.configId} and ${byHand(c, "g")} and g.business_date between ${c.lo}::date and ${c.hi}::date),
  mem as materialized (select m.group_id as gid, i.id, i.side, i.record_id as rec, i.business_date as bd from grp
      join ${matchMembers} m on m.space_id = ${c.spaceId} and m.group_id = grp.id
      join ${reconItems} i on i.space_id = m.space_id and i.id = m.item_id and i.business_date <= grp.gbd
      where i.config_id = ${c.configId} and i.status = 'matched'),
  gone as (select distinct gid from mem x where ${memberDeleted(c.sides, "x")}),
  lk as (select x.gid, i.id from mem x join ${reconItems} i on i.space_id = ${c.spaceId} and i.id = x.id and i.business_date = x.bd
      where x.gid in (select gid from gone) and i.status = 'matched' for update of i skip locked),
  whole as (select lk.gid from lk group by lk.gid having count(*) = (select count(*) from ${matchMembers} mm where mm.space_id = ${c.spaceId} and mm.group_id = lk.gid))
  select coalesce((select json_agg(gid) from whole), '[]'::json) as ids`;
}

/**
 * The second statement (after lockDeletedByHandSql locked groups `ids` whole): reverses those no KEPT_REASONS keeps,
 * as a person's approved undo does (applyBreakChange): reversed_by = this run, reverse_reason source_deleted; each
 * member whose record was deleted at the source closes "Source row deleted"; every other member goes back where a run
 * left it: an unmatch with its reason (in the Unmatch queue, with whoever had it; the passes pool every unmatch, so
 * the window's are paired again), an item that never broke open in the window (the step's end breaks what stays open)
 * or, outside it, an unmatch "No counterpart" of this run, so none is left open on a date no later run reads.
 * Resolution cleared, state_at now, version + 1. Answers { n }, the first `limit` reversed (each with a member to
 * open and its reference) and the dates changed.
 */
export function reverseDeletedByHandSql(c: StepCtx, ids: readonly string[], limit: number): SQL {
  const inWindow = sql`i.business_date between ${c.lo}::date and ${c.hi}::date`;
  return sql`with grp as materialized (select g.id, g.business_date as gbd from ${matchGroups} g
      where g.space_id = ${c.spaceId} and g.config_id = ${c.configId} and g.id = any(${`{${ids.join(",")}}`}::uuid[]) and ${byHand(c, "g")}),
  mem as materialized (select m.group_id as gid, i.id, i.side, i.record_id as rec, i.business_date as bd from grp
      join ${matchMembers} m on m.space_id = ${c.spaceId} and m.group_id = grp.id
      join ${reconItems} i on i.space_id = m.space_id and i.id = m.item_id and i.business_date <= grp.gbd
      where i.config_id = ${c.configId} and i.status = 'matched'),
  x as (select gid, array_agg(id) as ids, array_agg(bd) as bds from mem group by gid),
  ok as (select gid from x where (${keptReason(c, sql`x.ids`, sql`x.bds`)}) is null),
  gone as materialized (select x.id from mem x where x.gid in (select gid from ok) and ${memberDeleted(c.sides, "x")}),
  rg as (update ${matchGroups} g set reversed_by = ${c.runId}::uuid, reverse_reason = ${SOURCE_DELETED}, reversed_at = now()
      where g.space_id = ${c.spaceId} and g.id in (select gid from ok) and g.reversed_by is null returning g.id),
  up as (update ${reconItems} i set
      status = case when i.id in (select id from gone) then 'closed' when i.break_reason is null and ${inWindow} then 'open' else 'break' end,
      break_reason = case when i.id in (select id from gone) then ${memberGoneReason(c.sides, "x")} when i.break_reason is null and not ${inWindow} then ${NEAR_MISS_NONE} else i.break_reason end,
      break_run_id = case when i.id not in (select id from gone) and i.break_reason is null and not ${inWindow} then ${c.runId}::uuid else i.break_run_id end,
      break_state = case when i.id in (select id from gone) or i.break_reason is null or i.assignee_id is null then null else 'assigned' end,
      resolution = null, state_at = now(), version = i.version + 1
      from mem x where i.space_id = ${c.spaceId} and i.id = x.id and i.business_date = x.bd and x.gid in (select id from rg) and i.status = 'matched'
      returning i.business_date as bd),
  pick as (select distinct on (x.gid) x.gid, grp.gbd, x.id as item_id, r.ext_ref as ref from mem x join grp on grp.id = x.gid
      left join ${records} r on r.space_id in (${c.sides[0].sourceSpaceId}::uuid, ${c.sides[1].sourceSpaceId}::uuid) and r.id = x.rec and r.business_date = x.bd
      where x.gid in (select id from rg) order by x.gid, (x.id in (select id from gone)), x.side, x.id)
  select (select count(*) from rg)::int as n,
    coalesce((select json_agg(json_build_object('groupId', p.gid, 'businessDate', p.gbd::text, 'itemId', p.item_id, 'ref', p.ref) order by p.gbd desc, p.gid)
      from (select * from pick order by gbd desc, gid limit ${limit}) p), '[]'::json) as groups, ${datesOf("up")}`;
}
/** The reason a run's step end gives an item with nothing to pair (breaks.ts NEAR_MISS.none). */
const NEAR_MISS_NONE = "No counterpart";

/** A side's source as the by-hand reads take it. */
type SourceOf = { key: "a" | "b"; sourceSpaceId: string; sourceId: string };

/**
 * The person-made matches dated `from`..`to` that still hold a record deleted at the source, each with the reason it is
 * kept (KEPT_REASONS; one with no reason waits only for a lock or a later run of its date and is left out): the run
 * log's keptDeleted, read at the run's end, so it says every run while the match stands. At most `limit` listed.
 * Only the run's dates: a match dated outside them is neither reversed nor reported by this run.
 */
export function keptDeletedByHandSql(k: Keyed & { sides: StepCtx["sides"]; from: string; to: string; limit: number }): SQL {
  return sql`with grp as materialized (select g.id, g.business_date as gbd from ${matchGroups} g
      where g.space_id = ${k.spaceId} and g.config_id = ${k.configId} and ${byHand(k, "g")} and g.business_date between ${k.from}::date and ${k.to}::date),
  mem as materialized (select m.group_id as gid, i.id, i.side, i.status, i.record_id as rec, i.business_date as bd from grp
      join ${matchMembers} m on m.space_id = ${k.spaceId} and m.group_id = grp.id
      join ${reconItems} i on i.space_id = m.space_id and i.id = m.item_id and i.business_date <= grp.gbd
      where i.config_id = ${k.configId}),
  gone as (select distinct gid from mem x where ${memberDeleted(k.sides, "x")}),
  x as (select gid, array_agg(id) as ids, array_agg(bd) as bds, bool_or(status <> 'matched') as broken from mem where gid in (select gid from gone) group by gid),
  why as (select x.gid, case when exists (select 1 from ${reconDays} d where d.space_id = ${k.spaceId} and d.config_id = ${k.configId} and d.business_date = any(x.bds) and d.signed_at is not null)
      then 'signed_off' when x.broken then 'not_whole' else (${keptReason(k, sql`x.ids`, sql`x.bds`)}) end as reason from x),
  pick as (select distinct on (w.gid) w.gid, w.reason, grp.gbd, m.id as item_id, r.ext_ref as ref from why w join grp on grp.id = w.gid join mem m on m.gid = w.gid
      left join ${records} r on r.space_id in (${k.sides[0].sourceSpaceId}::uuid, ${k.sides[1].sourceSpaceId}::uuid) and r.id = m.rec and r.business_date = m.bd
      where w.reason is not null order by w.gid, m.side, m.id)
  select (select count(*) from pick)::int as total,
    coalesce((select json_agg(json_build_object('groupId', p.gid, 'businessDate', p.gbd::text, 'itemId', p.item_id, 'ref', p.ref, 'reason', p.reason) order by p.gbd desc, p.gid)
      from (select * from pick order by gbd desc, gid limit ${k.limit}) p), '[]'::json) as groups`;
}

/**
 * The person-made matches dated `from`..`to` holding a record its mutable source replaced with a newer version that
 * still counts, newer than `after` (per side, per business date of the newer version: the highest records.seq of that
 * date the last live run reading it had seen; a date no run read yet: every one), so a change is reported once by the
 * first run that reads its date: within a source seq follows commit order, so a record committed after that read has a
 * higher seq than any record of its date the read saw (owner, 30 Nov: kept as they are, counted in the run log). Only the run's dates: a match dated outside them is
 * not read. Each group once with a member to open (one that broke, side A first) and its reference; at most `limit`.
 */
export function changedByHandSql(k: Keyed & { sides: readonly [SourceOf, SourceOf]; from: string; to: string; after: readonly [Record<string, number>, Record<string, number>]; limit: number }): SQL {
  const src = sql.join(k.sides.map((x, n) => sql`(i.side = ${x.key} and r.space_id = ${x.sourceSpaceId}::uuid and r.source_id = ${x.sourceId}::uuid
      and nr.seq > coalesce((${JSON.stringify(k.after[n])}::text::jsonb ->> nr.business_date::text)::bigint, -1))`), sql` or `);
  return sql`with grp as materialized (select g.id, g.business_date as bd from ${matchGroups} g
      where g.space_id = ${k.spaceId} and g.config_id = ${k.configId} and ${byHand(k, "g")} and g.business_date between ${k.from}::date and ${k.to}::date),
  hit as materialized (select distinct grp.id, grp.bd from grp
      join ${matchMembers} m on m.space_id = ${k.spaceId} and m.group_id = grp.id
      join ${reconItems} i on i.space_id = m.space_id and i.id = m.item_id and i.business_date <= grp.bd
      join ${records} r on r.space_id in (${k.sides[0].sourceSpaceId}::uuid, ${k.sides[1].sourceSpaceId}::uuid) and r.id = i.record_id and r.business_date = i.business_date
      join ${records} nr on nr.space_id = r.space_id and nr.source_id = r.source_id and nr.natural_key = r.natural_key and nr.superseded_by is null
      where r.superseded_by is not null and r.natural_key is not null and (${src})),
  pick as (select distinct on (h.id) h.id, h.bd, i.id as item_id, rr.ext_ref as ref from hit h
      join ${matchMembers} m on m.space_id = ${k.spaceId} and m.group_id = h.id
      join ${reconItems} i on i.space_id = m.space_id and i.id = m.item_id and i.business_date <= h.bd
      left join ${records} rr on rr.space_id in (${k.sides[0].sourceSpaceId}::uuid, ${k.sides[1].sourceSpaceId}::uuid) and rr.id = i.record_id and rr.business_date = i.business_date
      order by h.id, (i.break_reason is null), i.side, i.id)
  select (select count(*) from hit)::int as total,
    coalesce((select json_agg(json_build_object('groupId', p.id, 'businessDate', p.bd::text, 'itemId', p.item_id, 'ref', p.ref) order by p.bd desc, p.id)
      from (select * from pick order by bd desc, id limit ${k.limit}) p), '[]'::json) as groups`;
}

/**
 * The highest records.seq of `side`'s source per business date `from`..`to` that has records: one index probe per date
 * (records_source_seq). A record of that date committed later has a higher seq (seq follows commit order), so a later
 * read of the changed matches starts past it (changedByHandSql `after`). Rows: d, seq.
 */
export function seqMarkSql(side: SourceOf, from: string, to: string): SQL {
  return sql`with m as (select d::date::text as d, (select r.seq from ${records} r where r.space_id = ${side.sourceSpaceId}::uuid and r.source_id = ${side.sourceId}::uuid
      and r.business_date = d::date order by r.seq desc limit 1) as seq from generate_series(${from}::date, ${to}::date, interval '1 day') d)
    select d, seq::text as seq from m where seq is not null`;
}

/**
 * The items of signed-off days in `from`..`to` whose record was replaced or deleted (it no longer counts) and that a
 * run therefore leaves as they are (owner, 30 Nov: a signed-off day is final): not closed, not in a match made by hand
 * or forced (byHand says those). Read once at a run's end over its dates, from the few signed-off days among them
 * (recon_days), so a run whose dates hold none reads nothing more. Answers { n }.
 */
export function signedOffKeptSql(k: Keyed & { sides: StepCtx["sides"]; current: SQL; from: string; to: string }): SQL {
  const src = sql.join(k.sides.map((x) => sql`(i.side = ${x.key} and ${records.spaceId} = ${x.sourceSpaceId}::uuid and ${records.sourceId} = ${x.sourceId}::uuid)`), sql` or `);
  return sql`select count(*)::int as n from ${reconDays} d
    join ${reconItems} i on i.space_id = d.space_id and i.config_id = d.config_id and i.business_date = d.business_date
    where d.space_id = ${k.spaceId} and d.config_id = ${k.configId} and d.signed_at is not null and d.business_date between ${k.from}::date and ${k.to}::date
      and i.sim_run_id is null and i.status <> 'closed'
      and not exists (select 1 from ${matchMembers} m join ${matchGroups} g on g.space_id = m.space_id and g.id = m.group_id
        where m.space_id = i.space_id and m.item_id = i.id and ${byHand(k, "g")})
      and not exists (select 1 from ${records} where (${src}) and ${records.id} = i.record_id and ${records.businessDate} = i.business_date and ${k.current})`;
}
