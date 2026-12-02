# Recon categories and Import Monitoring at scale

Status: approved by the owner, 30 Nov 2026 (DEC-067). Builds on DEC-066 (Import section) and the recon module.

## 1. Why

Around 30 recons are coming, each with one or more feeds. Monitoring's date grid (feed × 14 days) stops being
readable past a handful of feeds: what needs action drowns in green cells. The owner also wants recons grouped one level
up ("these three, KAI, GARUDA and INDOVISION, are biller recons"), and that grouping used across Sources, Recon,
Operation result and later menus, not only in Import.

## 2. Decisions (owner, 30 Nov)

1. The level above a recon is a **Recon category** (UI name; not "group"). Two levels only: Recon category › Recon.
2. A recon belongs to **one** category; a recon has **one or more** feeds; a feed may serve **several** recons.
3. The category is entered **once, where the recon is defined**: a field of the recon config. The recon's name is the
   recon config's name (menu Recon). Import stores neither: a feed's recons are **derived** (feed's table → the sources
   whose published version reads that table → the recons using those sources).
4. The catalog of categories is **global** (one list for every space), managed with a new permission
   `recon_category.manage` (Superadmin; the demo Admin gets it with every non-role permission). Reading the catalog
   needs only a session.
5. A category is **required for a new recon**; existing recons show as *Uncategorized* until set (one at a time on the
   recon's Configuration, or several at once from the recon list: **Set category**).
6. Setting a recon's category is **classification, not behaviour**: it applies at once, outside the versioned spec,
   **without approval**, by whoever may edit that recon's configuration; it writes an activity entry.
7. Space access is never widened: anything derived across modules is read **within the viewer's own spaces**
   (`withSpace` with the spaces the user may open). In Import Monitoring a feed whose recons the viewer can't see is
   listed under **Not in a recon you can see**.

## 3. Data

- `recon_categories` (owned by the recon module; global, no `space_id`): `id`, `name` (unique, case-insensitive, 1–60),
  `description` (≤ 300), `position` (order in lists), timestamps, `updated_by`.
- `recon_configs.category_id` (nullable FK to `recon_categories`, `on delete restrict`). A category in use can't be
  deleted (409 with how many recons use it); renaming applies everywhere.

## 4. API (shape; exact contracts in packages/shared)

- `GET /v1/recon-categories` (any session; paged like every list, with each category's recon count visible to the
  caller), `POST`, `PATCH /:id` (name, description), `PUT /order` (the whole order at once, 409 when the catalog changed
  meanwhile), `DELETE /:id` (`recon_category.manage`), activity `recon_category.create|update|reorder|delete`. At most
  100 categories (`RECON_CATEGORIES_MAX`), so a picker's one page is the whole catalog.
- Recon create takes `categoryId` (required); `PUT /v1/spaces/:spaceId/recons/:id/category` `{ categoryId | null }`
  (the config-edit space roles); bulk `POST /v1/spaces/:spaceId/recons/category` `{ ids | filter, categoryId }` with the
  bulk answer `{ done, skipped }`. Activity `recon.category_set` with before/after.
- Recon list rows carry `category { id, name } | null`; the list filters by category (multi, with facets).
- Sources list: filter "used by recons of category" (multi, with facets). Operation result: no category filter in the
  API (see §5).
- Recon module exports for other modules, through its index: the recons of a set of source ids with their category,
  read inside a given space scope (for Import Monitoring).

## 5. Web

- **Recon categories** page (catalog: name, description, order, recon count; create, rename, reorder, delete when
  unused), reached from the Recon area for `recon_category.manage`; others see categories only where they're used.
- New recon wizard: **Category** select under the name (required), with "Create category" for managers.
- Recon Configuration: Category field, saved at once (no version), with its own result toast.
- Recon list: a Category column and filter; bulk **Set category**; a view grouped by category.
- Sources list: Category filter ("Used by recons in category").
- Operation result: the recon picker grouped by category (catalog order, Uncategorized last), not a Category filter.
  Results are per recon: the page shows one recon's result at a time, so a filter across recons would have nothing to
  narrow; what a category helps with there is finding the recon, which the grouped picker does (decided 30 Nov, review).

## 6. Import Monitoring, redesigned

Management by exception: the first screen answers "is there anything to do?".

1. **MIS date D-1 at a glance**: one stacked bar over every feed (`BreakdownCard`): Imported · Late · Waiting · Not ready
   · Missing · Failed; a part filters the table.
2. **Needs attention**: the actionable issues, worst first (Missing past due, Failed, scheduler Stuck / Lock left /
   Connection failing, then Late today), each with its path (Category › Recon › Feed), since when, and its action
   (Retry, Rerun, Release, Open). The nav badge counts this list only. Empty: "All N feeds are complete for <date>."
3. **Recons table**, grouped by Recon category: one row per recon (ready when all its feeds are Imported for D-1), its
   feeds as chips; expanded, its feeds with a 14-day strip (thin ticks, not cells), last arrival time, scheduler state
   and next run. Filters (category, state, scheduler), search, saved views, columns, phone cards; default sort worst
   first. **Not in a recon you can see** and feeds no source reads yet are their own sections.
4. **Feed page** `/imports/monitoring/<feedId>`: a month calendar of the feed's dates (the old grid, for one feed),
   its runs, checks and history (moved here from the bottom of Monitoring), per-date actions.
5. **Punctuality** per feed (feed page, and a column): median arrival time and % on time over the last 30 MIS dates.
6. **Today's timeline**: 06:00–17:00 axis, a mark for when each feed's D-1 arrived, its due line; late ones stand out.
   Removed (owner, 2 Dec): arrival time lives in the feeds table's Last arrival column (the clock time, with the date
   when it isn't today).

7. **Failed runs are issues** (owner, 30 Nov): a scheduler is **Connection failing** when its latest run failed because
   the DWH *or the staging database* couldn't be reached (today only a failed date check counts, so a staging refusal
   before any check left the scheduler "On schedule" until the date went Missing). The message names which database
   and why (such as the staging database refusing the host by pg_hba.conf). Any other failed latest run is **Last run
   failed** with its message. Both are in Needs attention and the badge, and clear on the next successful run.
8. **Every run stays in the log** (owner, 30 Nov: "buat real log"): Runs lists every run, "No date to do" included, with
   no hidden default filter. Housekeeping stays the janitor's (run and check rows past the retention, today
   AUDIT_RETENTION_DAYS); staging history and stg data are never purged.

9. **Connection refusals stay visible even when a retry succeeds** (owner, 30 Nov: "walaupun sudah retry dan berhasil gw
   mau tau kalo itu sudah mengalami penolakan … banyak scheduler pasti banyak yg hit ke db"). Each import run and each
   source pull records how many connection attempts were refused before it connected (0 normally), shown in their logs
   ("connected after 2 refused attempts"). Monitoring shows a **Connections** panel: refused attempts per database
   (staging, DWH) over the last 24 hours and 7 days, the share of attempts refused, and when the last one happened;
   a share above a threshold is a Needs attention item ("The staging database refuses connections often: N of M in the
   last hour"), so a DBA problem is measured, not hidden by retries. Load stays bounded: at most 3 attempts per
   connection with backoff, new connections only when the pool has no idle one, imports at most 2 runs at once and
   pulls at most 4 per worker; a refused login is rejected at the pg_hba check before any query.

The old date grid leaves the main page. Every region keeps the five states; lists are server-side.

10. **One action to run dates** (owner, 30 Nov): a feed's calendar chooses MIS dates (a press toggles a day, Shift
   extends from the last one; days not due, before the first MIS date or held by a stopped run can't be chosen and say
   why) and "Run N dates…" opens one dialog: per date what happens from its state (not loaded = load, Failed = released
   then read again, Imported / Late / Rerun = read again, rows replaced), a Dry run switch, Start = one run now of exactly
   those dates (`POST …/run { dates, dryRun }`; the dialog first asks `GET …/run-plan` what the run would do, and
   replacing rows is confirmed). Needs attention only points (owner, 30 Nov): each item is one link to its feed's page,
   its missing, failed or late dates chosen on the calendar (`?dates=`, read once); a stuck run leads to the Runs log
   and a held lock to the feed's page, where Release lives. The run is followed by its job until it ends (the page
   refreshes as it moves, its result a toast). Runs of one feed never work at once: a scheduled one meeting a live run
   is recorded as skipped, a manual one waits. Rerun and Retry leave the date's details (Release stays); the Schedule
   tab's Run now becomes a pointer to the calendar.
11. **By recon | By feed** (owner, 30 Nov): the table panel switches between the recons by category and every feed flat
   (`GET /api/imports/monitoring/by-feed` + facets, each feed with the recons the viewer may see, or why none); the view
   is in the URL and saved views, the filters are shared.

E2E coverage (web, 30 Nov): the E2E stack has no staging database, so every Monitoring read answers 409 "staging isn't
set up". `responsive.spec.ts` and `a11y.spec.ts` cover /imports/monitoring and /imports/monitoring/[feedId] in that
state; `no-flicker.spec.ts` leaves them out (a non-200 read isn't prefetched, so the browser reads it after hydration)
until the E2E stack gets a staging database with demo history. `permissions.spec.ts` checks a Viewer gets 403 on the
new endpoints and a real 404 on both pages.

## 7. First deploy (owner, 30 Nov)

Right after the migration, before anyone creates a recon: create the Recon category **Biller**, then set it on the
recons **REKON KAI**, **REKON GARUDA** and **REKON INDOVISION** (space CTOP ECRS), through the app's own functions so
each change is in the activity log. Kofis, Kofis New and Kofis Newest stay Uncategorized until the owner picks theirs.

## 8. Revised source data (design agreed with the owner, 30 Nov; not built yet)

Data at the source (DWH or a file) may change after it was loaded, for host and biller feeds alike. A date read again
must not change a transaction's identity, or the sources reading the stg table (mutable, key `uuid`) store it twice.

- **Business key per feed** = the table's dedupe key, editable after the table exists ("Change dedupe key": checks the
  rows already there stay unique under the new key, then swaps the stg unique index in one step, in the activity
  log). For the host feeds: **date + ref_id + ref_number** (owner, 30 Nov). `amount` is out: a corrected amount is a
  change, not a new transaction. ref_id alone isn't unique: a failed attempt and its retry share it (stg_kai_host and
  stg_garuda_host, 3 Nov), with different ref_numbers.
- **A date read again** is compared row by row on that key: same → untouched; changed → updated in place (`uuid` kept,
  `updated_at` new, the old values kept in a versions table); new → added; gone from the source → soft-deleted
  (`deleted_at`), never removed. History records the version with its counts (changed, added, deleted).
- **Downstream**: sources read only rows whose `updated_at` moved, so a change supersedes the old record (same `uuid`)
  and a soft delete voids it (new support in Sources); recon reopens the matches of replaced or voided records at its
  next run (REC-FUT-15, to verify). A business date signed off in a recon isn't changed **there**: each source
  quarantines the change (see the 2 Dec decision below), until a rerun request reopens the date in that recon.
- **Seen in Monitoring**: a date's versions and their diff; rolling a date back = applying an earlier version the same
  way.
- **Decisions, 30 Nov (later):** the dedupe key only (no whole-row fallback): the developer or user must know and set
  it; a run of an IMPORTED date updates only the rows that changed. ~~A business date **signed off** in any recon reading
  the feed's table can't be run from the feed~~ (replaced 2 Dec, below). Recon: automatic
  matches whose record was replaced are reversed and paired again at the recon's next run (REC-FUT-15, live since
  22 Nov); a **manual** match: deleted record → reversed; changed → kept, counted in the run log (owner, 30 Nov; no
  flag on the Operation result).
- **Decision, 2 Dec: the sign-off lock lives at the source, not at the feed.** One feed's stg table can serve several
  recons, each through its own source (one source = one recon), so a date signed off in recon A must not stop the feed
  reading that date again for recon B. The feed loads, retries, revises or holds a signed-off date like any other (Run
  plans `load` / `retry` / `revise` / `held`; the calendar lets it be chosen; scheduled runs don't skip it). Each source
  keeps its own recons' signed-off business dates final: a row of such a date is quarantined ("Business date … is
  signed off in a recon, so it is final: this row was not stored", REC-FUT-16 at the source) and its records stay as
  they are; recon intake leaves signed-off days alone. The feed-level check (`recon_table_days_signed`, drizzle/0094)
  is dropped (drizzle/0103).
- **Built, 30 Nov (Sources and recon side):** a mutable source's version may name a `deleted_when` column (stg:
  `deleted_at`). A row read with a value there adds no record: its raw row is stored as the tombstone that voids the
  key's current record (`superseded_by` = the tombstone's id); a deleted row whose key has no record stores nothing; read
  again without the value, the row counts again as a new version. Pulls and files count the rows that voided a record
  (`source_pulls.deleted`, `source_files.rows_deleted`, migration 0092); a pull rollback makes them count again. At its
  next run the recon reverses automatic and suggested matches holding a voided record and closes its items with
  "Source row deleted" (no record of its key counts) or "Source row replaced". No flag is shown on the Operation
  result (owner, 30 Nov). **Manual match: deleted record → reversed; changed → kept, counted in the run log** (owner, 30 Nov): a match made by
  hand or forced (kind manual, a FORCE_MATCHED one included) holding a record deleted at the source is reversed at the
  next run of its date (`reverse_reason` source_deleted), only for a source with `deleted_when`; the deleted member
  closes "Source row deleted", every other member is unmatch again with its reason (one outside the step's window that
  never broke: "No counterpart" of the run), so the next runs pair them again. Its members are locked first and the
  decision is read on a fresh snapshot. It is kept, and said with why on every run (`counters.byHand.keptDeleted`),
  while a member is on a signed-off day, a member is no longer matched (`not_whole`), a pending approval request names
  one, a posting of one is being sent (queued, sending, or in an open posting group) or was sent or its outcome is
  unknown (posted, failed, timeout; the approved force match that made the group counts only when its own posting
  posted or timed out: a failed one booked nothing). Notifications never hold it. An approved force match keeps its
  request as decided, as after an approved undo. One whose record changed and still counts stays as it is; the run
  counts it once in `counters.byHand.changed`: per source and business date, records.seq past where the last live run
  reading that date stopped (`counters.handSeq`, the latest 62 dates, not answered). The run page lists each with a
  member to open. Only the run's dates are read.
- **Signed-off dates are final (owner, 30 Nov):** no rerun request is planned. Going forward the recon's intake leaves a
  replaced or deleted record of a signed-off day as it is (its automatic match and its unmatch item); a run counts those
  items once over its dates in `counters.signedOffKept`. At the source, a watermark pull or a file never adds, replaces
  or voids a record of a business date a recon of any space reading the source signed off (REC-FUT-16): per natural key
  the batch's last line decides; a held row is quarantined on that date, "Business date … is signed off in a recon, so
  it is final: this row was not stored.", and counted as quarantined once (a look back reading it again stores and counts
  nothing; an unchanged row read again is never held). The signed-off dates are read once per transaction (a file
  once, a pull once per page), `recon_source_closed_days` (drizzle/0096; it also rebuilds `recon_source_day_closed`
  to read every space under a schema owner without BYPASSRLS). Signing a day off takes the recon's run lock and its
  sources' ingest locks (without waiting: busy is a 409 saying why), and a snapshot checks the date again in the
  transaction that would make it active.
