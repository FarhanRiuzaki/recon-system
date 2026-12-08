# Import file feeds: FTP / SFTP files, zip packages and print reports

Status: **draft for the owner's review** (1 Dec 2026; owner answers to §15 folded in the same day). Builds on DEC-066 (Import section), the host feed design
(2026-11-27-import-host-design.md) and revised source data (2026-11-30-recon-categories-and-monitoring-design.md §8).

## 1. Why

Besides the DWH, the bank's data arrives as files on FTP or SFTP servers: biller files (today loaded by the Python
`import-engine/import-biller`), card scheme and switch reports (VISA Base II, MasterCard IPM, ATM switch, Artajasa),
card system journals and merchant lists. Many of them are not clean data files but **mainframe print reports**:
repeated page headers, column titles, two lines per transaction, section values printed once above their rows
(`ISSUER : …`, `PRODT CODE 100 …`), subtotals and a TOTAL. Some come zipped, one or several files per zip.

The owner wants these loaded **the same way as the DB feeds** (one feed = one stg table, mapping, dedupe key, scheduler,
calendar, Run, revisions, Monitoring), and set up **user-friendly**: a new format is scanned and read by the app itself,
the user only checks and confirms.

## 2. Decisions (owner, 30 Nov – 1 Dec)

1. Servers: **FTP and SFTP**, chosen per connection.
2. Zip packages come in three shapes, all supported: one file → one stg table; many files → one stg table; many files
   → many stg tables. **Password-protected zips are supported** although none is used today.
3. Card numbers are stored in the stg tables **in full** (no masking in the data).
4. A file's own control total (its TOTAL / HASH TOTALS line) is **checked**; a file that doesn't match is not loaded.
5. All seven sample formats matter; none is dropped.
6. The three billers (KAI, GARUDA, INDOVISION) **move** here from import-biller once this is built.
7. A new format is **auto-detected**: the app proposes how to read it, shows the rows, the user confirms (§7).

Recommendations still to confirm are marked **(to confirm)**.

## 3. What a file feed is

A file feed is an Import feed of kind `file` beside today's `db_host`. Everything after "the rows of one MIS date" is
shared with DB feeds: the stg table (create or adopt), mapping, dedupe key, history in `import_file_history`, the claim
lock, the scheduler, the calendar and Run (load / retry / revise / held), revisions by dedupe key (uuid kept, soft
delete) and Monitoring. A date a recon signed off is no exception: the lock lives at each source (owner, 2 Dec). What is new is **where the rows come from**:

```
Connection (FTP | SFTP)  →  Location of one MIS date's file  →  [Package: zip → member(s)]  →  Format (read rows)
     →  Totals check  →  Mapping to the stg table  →  the shared load / revise path
```

## 4. Connection

- Kind `ftp` or `sftp`; host, port, user, and either a password or (SFTP) a private key. Secrets are encrypted like
  every connection secret (`DATA_ENCRYPTION_KEY`), never shown again, never logged.
- **SFTP**: the server's host key fingerprint is shown on the first test and **pinned** when the user confirms it; a
  changed key refuses the connection until someone confirms the new one (no silent trust).
- **FTP**: plain FTP sends the password unencrypted; the form offers *Explicit TLS (FTPS)* and says so when it is off
  (allowed, since some servers only speak plain FTP).
- **Test connection** lists the folder a feed's location points at, so the user sees the files before saving.
- **One connection per feed** (owner, 1 Dec: the servers usually differ per source), set on the feed's own page as a
  DB feed's connection is today (`import_connections` scope `feed`, engine `ftp` | `sftp`).
- Retries on a refused or dropped connection as the DB connectors do (3 attempts, backoff), counted in the
  Connections panel of Monitoring (refusals per server).

## 5. Location of a date's file

- **File date** (owner, 1 Dec): a file feed's batch is keyed by the date written in its file name; there is no MIS date
  and no offset from another date. `import_file_history.file_date` and a check's date hold the File date (for the billers
  it is the same date as before: their offset was 0). Screens and messages say "File date" for a file feed and "MIS date"
  for a host feed (`batchDateTerm`), and "date" in a list of both.
- A **path template** whose date tokens are the File date: `/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt`,
  `/out/H2HBM-{ddMMyy}_*.txt`. A `*` allows the unknown part of a name (sequence numbers, times:
  `CXRM010_MD{ddMMyyyy}*.TXT`); several matches are all taken (§6 *many files*), or refused when the feed expects one.
  The form shows an example: "File date 29 Nov 2026 → /20261129/MEGA_KAI_20261129.txt".
- **Ready** = the file exists and its size didn't change between two looks a minute apart (a file still being
  uploaded is never read half). An empty file is a real file (0 rows), as in import-biller.
- **Due**: a file's arrival relative to its File date varies (the billers' file of D arrives on D + 1 around 14:47;
  SCM5420 is named for the day it is produced), so a file feed is due `due.days` days after its File date (0 to 7,
  default 1) at its due time, plus the grace; Monitoring's late / missing states and the calendar's "not due yet" use it.
- The downloaded file is **kept for 30 days** (owner, 1 Dec), the original bytes with their SHA-256, for audits, the
  preview of a recent date and a re-read without the server: on a volume of its own, `IMPORT_FILES_DIR`
  (`/data/import-files`, written by the worker, read by the API), one folder per feed and date; the janitor removes
  files past `IMPORT_FILE_RETENTION_DAYS` (30). The stg rows and `import_file_history` are kept forever as today; a
  revision compares the new file with the stg rows, so it never needs the old file.

## 6. Packages (zip)

- A **package** is "one zip per date at this location" with an optional password. It is downloaded **once per date**
  and shared by every feed that names it; each feed then picks its **members** by a name pattern
  (`PT.BANKMEGA_BPJSKS_{ddMMyyyy}.RTG`, `*_ACQ_*.txt`).
- The three shapes:
  1. **one file → one stg**: a package with one feed, one member.
  2. **many files → one stg**: the feed takes every matching member; each member is read on its own (no state carried
     from one member to the next), checked against its own totals, and its rows carry the member's name in the system
     column `source_member`. A member that doesn't read like the confirmed format fails the whole date for that feed,
     nothing partly loaded.
  3. **many files → many stg**: several feeds on one package, each with its own pattern, format and history; one
     feed failing doesn't hold the others.
- Passwords: ZipCrypto (legacy) and WinZip AES-128/256, stored encrypted like a connection secret.
- Safety: the zip is read into a temp file (the central directory needs random access); member names are never used as
  paths; uncompressed size and compression ratio are capped (zip bombs); ZIP64 supported; a nested zip is refused.
- History: one history row per feed per date, naming the package file, its hash and the members it read.

## 7. Formats and auto-detect

### 7.1 Formats

The Sources module already reads **delimited** (delimiter, quote, header, encoding, skip lines), **fixed width**,
**Excel** and **several record kinds by marker** (header / detail / trailer). A file feed uses the same readers and
adds one: **Report**, for print reports:

- **Page structure**: the page header template (lines that repeat once per page) and column-title lines, skipped.
- **Record kinds**: a report may print several tables (H2HBM: cardholder activity, terminal activity, transfers,
  summary); the feed loads one kind (or one per feed on the same file).
- **Lines of a record**: a lead line plus fixed continuation lines (NPG and SCM5420: two lines per transaction), each
  with its own column spans; or **label : value blocks** (VISA Base II, MasterCard IPM: one record = a block of
  `LABEL: value` fields between separators, stitched back when a page break cuts it).
- **Context fields**: values printed above the rows (`ISSUER`, `PRODT CODE`, `REP DATE`, `BANK CODE`) carried onto
  every row below until they change.
- **Fill-down**: a column printed only on the first row of a group (MERCHTXNR's MID).
- **Values**: numbers with thousands separators and signs (`1,295,276.00`, `.00`, trailing `-`), dates in the report's
  own forms (`30112026`, `04-10-26`, `2026/10/03`, `26/10/03`), times, composite values split into parts
  (`1,185,000.00-360` → amount, currency).

### 7.2 Auto-detect (prototype measured, 1 Dec)

A user uploads a sample (or picks a file on the server). The app scans it and proposes the whole reading; the preview
shows the sample with every line marked (page header, column titles, record line 1 / 2, context, total, skipped) and
the rows as a table. The user corrects and confirms. Measured on the eight samples (seven reports and the BPJS zip),
fully automatic, one shared rule set:

| Sample | Read | Own totals |
|---|---|---|
| NPG (debit EFT) | 804 rows, 2 lines each | count and amount 40/40 sections |
| CXRM010 (MasterCard IPM) | 376 label blocks, 99 fields | count; amount at ×100 (minor units), found by itself |
| CXRV010 (VISA Base II) | 599 label blocks, 113 fields | count and amount |
| H2HBM | 5 tables (activity, transfers, summary) | matched but the summary's own GRAND TOTAL |
| H2HBMALLO | 1,117 rows | count and amount |
| MERCHTXNR | 26,599 rows, fill-down MID | amount 948/948 merchants (no count printed) |
| SCM5420 (123 MB) | 536,947 rows, 2 lines each, 12 s, ~100 MB memory | totals exclude some transaction codes: a rule to set (§8) |
| BPJS (.RTG in zip) | 1 recap row | amount |

Automatic: page and header structure, record kinds, multi-line grouping, context fields, column spans, number and
date typing, card-number columns (Luhn) and the totals check. **The user confirms**: which kind the feed loads, column
names (0–15 % per file came out wrong: labels printed off their data or over several columns), ambiguous dates
(`26/10/03`), splitting composite values, fill-down, and which total line to check against (with a code filter or a
×100 scale when the file needs one).

The confirmed reading is stored in the feed's spec as data (positions, labels, patterns), never as code; the reader is
one streaming engine (constant memory, any file size).

### 7.3 Every day, not only at setup

A file that no longer reads like its confirmed format (page header missing, lines that fit no kind above a small
threshold, a total line missing) **fails** with what didn't match, before anything is loaded; the user re-runs detect
on it, compares, confirms the change (a new feed version, in the activity log) and runs the date again.

## 8. Totals check

- Suggested by detect when one total line matches uniquely; the user confirms which line and which figures (count,
  amount, debit / credit), any ×100 scale, and a **code filter** when the report's total leaves codes out (SCM5420:
  inter-transfer and some adjustment codes are not in its DB / CR totals).
- Per section totals are checked per section, file totals over the file.
- A mismatch **fails the file** (owner, decision 4): history FAILED with "Total doesn't match: file says 376 rows /
  29,233,564,600, read 375 / …", nothing loaded, a Needs attention item.
- A file without any total (some biller files): the check is off for that feed, stated on the feed's page.

## 9. Mapping, table, dedupe, revisions

- The read rows (named columns, context fields, `source_member`) map onto the stg table with the same CEL mapping as a
  DB feed's query card (`row.<column>`); a date and time printed in one field split as today in import-biller.
- Create or adopt the table, the dedupe key (editable, checked unique) and "Prepare for revisions" as for DB feeds.
- **A changed file** (same date, different hash: the biller re-sent a corrected file) is a revision: compared on the
  dedupe key, changed rows updated in place, new added, missing soft-deleted; a business date a recon signed off is
  revised too, and each source reading the table keeps it final for its own recons (owner, 2 Dec).
- A file whose content is identical to the loaded one adds nothing (no new version).

## 10. Security and data

- Card numbers are stored in full in stg (decision 3) and **shown in full in the detect preview** (owner, 1 Dec),
  which only `import.manage` holders open. They are masked in every log line, error message and the activity log.
- Sample files uploaded for detect are kept only for the editing session, never in the repository (the owner's
  samples folder is gitignored: the repository is public).
- No user-supplied code runs: formats are data; paths and member names never reach the file system as paths.
- Permissions as for DB feeds (`import.view`, `import.manage`); connection secrets and zip passwords need
  `import.manage` to set and are never returned.
- The DWH rule is untouched (file feeds don't talk to the DWH).

## 11. Screens

- **Feed › Connection**: the feed's FTP / SFTP server, test (folder listing, SFTP fingerprint).
- **New feed › Kind: File**, a wizard:
  1. Connection and location (path template whose tokens are the File date, the server's matching files listed for a chosen date);
  2. Package (when zipped: password, member pattern, the members of a chosen date's zip);
  3. **Read the file**: detect on a sample, the marked-up preview, record kind, columns (one row each, its characters as
     printed on the sample with the one either side; rename, split, merge), dates, fill-down;
  4. Totals check (suggested line, figures, filter or scale, the result on the sample);
  5. Table and mapping, dedupe key;
  6. Schedule, due and grace.
- Feed page, calendar, Run, Monitoring: as DB feeds; a file feed's date shows the file name, size, hash, members and
  the totals result.

## 12. Moving the three billers

1. Build their feeds with the **same history source** (`KAI_BILLER`, `INDOVISION_BILLER`, `GARUDA_BILLER`) and adopt
   their stg tables, so the dates import-biller loaded count as loaded.
2. Dry runs on past dates must give the same rows and keys as stg holds.
3. Switch: turn the feed's scheduler on and the import-biller cron off in the same window; keep import-biller's code
   untouched for a fallback week.
4. **While import-biller still runs a biller, its feed here runs dry runs only** (scheduler off, Run with Dry run): no
   real load from both. import-biller deletes and re-inserts a date's rows on a revision, ignores a recon's sign-off and
   doesn't take this engine's writer lock, so two writers on one stg table could undo each other's revisions or change
   a signed-off date. The switch is atomic: our scheduler on and the import-biller cron off in the same window, never
   one without the other.

## 13. Build order (to confirm)

1. FTP / SFTP connections, location and ready check, delimited / fixed-width files, totals off, the three billers
   moved (smallest step that replaces import-biller).
2. Report format, auto-detect and the totals check: the seven sample formats.
3. Zip packages (three shapes, passwords).

Each step ships with its tests, docs and an independent review before it is deployed.

## 14. New dependencies (to confirm)

- An FTP client and an SFTP client (pinned exact, AGENTS.md §5); candidates: `basic-ftp`, `ssh2-sftp-client`.
- Zip: the prototype read members with Node's own zlib; ZipCrypto and WinZip AES can be done with Node's crypto, so no
  zip library is needed (**to confirm** after the build of step 3).

## 15. Owner answers (1 Dec) and what stays open

1. Connections: one per feed (§4).
2. Downloaded files: kept 30 days, where the app sees fit (§5: `IMPORT_FILES_DIR`).
3. Card numbers in the preview: in full (§10).
4. Table names: written by the user on the feed, as for host feeds (`stg_<name>`); which recon reads them is decided
   per feed later.
5. Open: the FTP / SFTP servers and accounts for each source (the owner provides them in the app; never stored outside
   its encrypted secrets).
6. Open: the build order (§13).

## 16. Stage 1 as built (1 Dec, not deployed)

Built: feed kind `file` (spec `ImportFileFeedSpec`: location, read, table, one mapping, schedule; a host feed's spec,
hash and behaviour unchanged), its own FTP / SFTP server (`import_connections` scope `feed`, engines `ftp` | `sftp`,
migration `0097_import_file_feeds`), the location (date tokens, file date offset, `*` in the name, one file per date),
the ready check (the size held over `readySeconds`, default 60; a run's dates take their first look together and wait
once), the kept files (`IMPORT_FILES_DIR/<feed>/<date>/<sha256>/<name>`, removed by the worker past
`IMPORT_FILE_RETENTION_DAYS` under the janitor's lock: the API's mount is read-only, so the API's janitor can't), the
Sources file reader for delimited and fixed-width text (`readRows`, `detect`, the shared `components/file-read`), the
billers' converters (`digits_amount`, `parse_time` / `parse_date` with `|` alternatives, `upper`, `trimmed`,
`word_at`, `last_word`) and the three billers' parts (`billerFileParts`), refusals counted in `import_runs.refused_file`
and Monitoring's Connections ("File servers", one row), the wizard (Kind: Database | File) and the feed's tabs.

**History, as import-biller writes it.** `source` = the feed's history source (`KAI_BILLER` …), `file_name` = the file's
own name on the server, `file_date` = the MIS date (= the file's date for the billers, offset 0), `file_size` and
`file_hash` = the file's bytes and their SHA-256, `remote_path`, `remote_size`, `remote_mtime`, `downloaded_at` as its
sidecar; statuses, the PROCESSING claim, total / inserted / duplicate-in-file / already-in-db counts, the same bytes
skipped (`update_remote`), a FAILED parse, and a file re-sent the same day (its REVISION rule) or after a failure
(CHANGED_AFTER_FAILURE) taken again by a scheduled run. A date's versions are found by its file date (a host feed's by
`<prefix>:<date>`), so a name that changes between versions (a `*`) stays one date.

**Differences from import-biller** (checked by `file-feeds.test.ts` "parity with import-biller"):
- A revision is the engine's (spec 2026-11-30 §8): rows updated in place by the dedupe key, new ones added, missing ones
  marked deleted (`deleted_at`: Prepare for revisions once on an adopted biller table); import-biller deletes the old
  version's rows and inserts the new ones. `replaced_rows` = updated + marked deleted.
- A forced Run of a date already imported with the same file closes its claim as SUPERSEDED "No change" (the host feeds'
  rule); import-biller's `reimport` re-inserts the rows.
- A line with another number of fields than the format declares fails the file; import-biller fails only a line with
  fewer fields than it maps (GARUDA's trailing `;` is declared as a seventh, empty column). A line of spaces only fails
  too (import-biller skips it).
- Fields are not split on `;` inside quotes either way (quote off for the billers); the encoding is UTF-8 with a byte
  order mark honoured (import-biller: utf-8-sig, bad bytes replaced).

**Review fixes (1 Dec).** A stored password or key goes only to the engine, host, port and user it was saved for (and
then only to the pinned SFTP host key); the DWH host connection's test follows the same rule. A typed server, an edited
spec and a file's rows need `import.manage` (`…/file-preview`; card numbers are in full), the host feeds' saved
preview stays `import.view`. `*` is matched in linear time, at most 4 in a name of 255 characters. SFTP keepalive, a
60 s limit per listing or look and per quiet transfer; a run is stopped at its `maxMinutes` (its connections closed,
FAILED "Stopped after N minutes"); an API test, detect or preview past its deadline closes its connection and retries
nothing. `IMPORT_FILE_MAX_MB` (64, at most 512) refuses a larger file before and while it is downloaded. A file feed
claims a date under any name. A file changed on the server after the day its date was loaded is said once in the check
log and as a Needs attention item (`file_changed`) until the date is run (relooked over the last 14 MIS dates). PASV's
address is never followed (the control host's is used); the purge holds a session lock on its own connection, no
transaction, and skips a date folder touched in the last day; server times are whole seconds; plain FTP is said on
the test and the feed page.

**Left for later:** stage 2 (Report format, auto-detect of reports, the totals check), stage 3 (zip packages), Excel,
a sample uploaded from the computer (the sample is read from the server), FTPS certificates of an internal CA (Node's
default trust store is used), a file read whole into memory (a 123 MB report needs the streaming reader of stage 2).

## 17. Stage 2 as built (1 Dec, not deployed)

Built: the **Report format** (§7.1) as data in the file feed's `read` (`ImportReportRead`: `{ format: ImportReportFormat, columns }`,
`packages/shared/src/contracts/import-report.ts`; a delimited / fixed-width `read` is unchanged, so the billers' specs,
hashes and reading stay as in stage 1): the carriage-control column (`asa`), the page start line's key and the keys each
page-header line may have, skipped lines (column titles), context lines and page-header text positions, every record kind
(page-header shapes, column-title keys, each record line's token shapes, a labels layout's lead label), the kind the feed
loads and its columns (characters `[start, end)` of record line `line`, or a `label`), the context values carried onto the
rows, value rules (text, number with `.` or `,` decimals, a date in one of 24 forms, a time; a composite split into its
number and the rest), fill-down, the totals check and the every-day threshold.

**One engine** (`packages/shared/src/import-report.ts`, zod-free): `ReportReader` reads a line at a time with constant
memory (the page header, the record and the total block in progress, the context and fill-down values); a record cut by a
page break is stitched back (a ruler or blank line right after a page header belongs to the break); `ReportRun` adds the
totals check (§8) and the every-day check (§7.3). The API runs it on the kept file (`report-file.ts`, streamed from disk);
the browser runs the same code on the sample, so the editor's preview is the run's reading.

**Values** reach the mapping as `row.<name>` already read: numbers as canonical decimal text (`1,295,276.00` →
`1295276.00`, `1,234-` → `-1234`, `.00` → `0.00`), dates as `YYYY-MM-DD` in the confirmed form (a two-digit year is 20yy
below 70, else 19yy), times as `HH:MM:SS` (hundredths dropped). A value that doesn't read stays as printed, so the table's
column check refuses it and the date fails rather than loading a guess.

**Totals** (§8): a total block is a TOTAL / TOT / FREK / COUNT= / HASH TOTAL line and the lines under it; it is named by its
first line up to its first digit (`TOTAL FREK. JUMLAH IDR`, `*** HASH TOTALS *** COUNT`) and its numbers are read in order.
A figure compares the number at one position (or two added: approved + declined) with the count of the rows, or the sum
of a number column, of the loaded kind since the last such block (`section`) or in the file (`file`), ×1 or ×100, with an
optional code filter (`where`: only rows whose column holds one of the codes). Sums are exact (integers of millionths).
Only blocks on the loaded kind's pages count. A mismatch fails the date after the claim and before the load (history
FAILED "Total doesn't match (the total on line 525,057): the file says … ; read … . Nothing was loaded."), as does a total
line missing from a file with rows, or rows after the last section total. Results are stored on the check
(`import_checks.totals`, migration `0098_import_report_totals`) and shown in the date's details and the run log's Totals
column; the preview answers them too (`ImportPreviewDto.report`). A feed without totals says "Totals check off" on its
File tab (delimited files included).

**Every-day check** (§7.3): a file fails before anything loads when the page header never appears, when more lines fit no
layout than allowed, or when the total line is missing; the message names the first such line by its number only (a
line may hold a card number). Allowed: the format's `unclassified` when set (at most 10,000), else one in a thousand of
the non-blank lines, at most 50; none when the feed has no totals check (nothing else would catch a row read wrong), as
the File tab says.

**Detect** (`apps/api/src/modules/imports/report-detect.ts`, the prototype's rules made production code): on a sample —
the whole file up to 10,000 lines, else its first 5,000 and last 1,000 lines — it proposes the format, every kind with its
columns, card-number columns (Luhn), dates to confirm with the forms they also fit, the context values and, per kind, the
totals check when one total line matches every section of the sample uniquely (one position for the count; per number
column one position and scale), else why not. Three routes, all `import.manage` (card numbers in full, nothing kept):
`POST /v1/imports/file-detect/report` (a new feed's server as typed), `POST /v1/imports/feeds/:id/detect/report` (a saved
feed: the kept copy of an imported date, its first 8 MB and last 1 MB, else the server's file, its first 8 MB) and
`POST /v1/imports/report-sample` (a file picked on the computer: raw bytes streamed like the inbox upload and the Sources
sample, exempt from the 64 KB limit, at most 10 MB counted while read; a bigger file is sent by the browser as its first
8 MB and last 1 MB). The sample from the server is its head only: a file-level total line at the end of a file over 8 MB
isn't seen until a kept copy exists (or the user picks the file on the computer).

**Streaming and size.** Both readers stream from the kept file (the Sources reader always did: `readRows` is a line
iterator). The rows a date loads are still held, as the engine holds a DB feed's, for the dedupe and the revision
compare: so two caps keep the worker's memory safe, `IMPORT_FILE_MAX_MB` (default 256, at most 1024) and
`IMPORT_FILE_MAX_ROWS` (default 1,000,000), the second checked while reading (past it the date fails, nothing loaded).
Measured: 540,000 rows of a two-line report with 17 values each (the 123 MB SCM5420 has 536,947), read and mapped, peak
at about 1.1 GB of worker memory; the reader alone holds only the record in progress (a synthetic 40 MB report streams
in well under 64 MB of heap, `report.test.ts`). Loading set-based through the staging database (COPY into a scratch table,
compare there) would lift the row cap: not built.

**Screens.** Read the file asks what the file is (Delimited or fixed width | Print report); the report editor
(`report-read.tsx`, loaded with `next/dynamic`) reads a sample from the server or the computer, marks up every line (a
colour chip with its words: page header, column titles, record line 1 / 2, context, total, skipped, fits no layout),
picks the record kind, edits the columns, one row each with its characters as a record's line prints them (rename, type, date form, decimal mark, split at a
character, merge with the next, remove, fill down, keep a composite's rest), the context values, shows the rows read, the
totals check with its result on the sample, and the every-day threshold.

**File date (owner, 1 Dec).** A file feed's batch is keyed by its File date, the date in its file name: the location's
`offsetDays` is gone (spec, wizard, File tab, example, `resolveLocation`); a file feed's `due` takes `days` (0 to 7,
default 1). Migration `0099_import_file_date` removes `location.offsetDays` from every file feed's stored spec and sets
`due.days` to 1 where it is missing (the three billers: their due stays the next day), so strict parsing keeps working;
host feeds are untouched (`test/db/migrate.test.ts` "0099"). File feeds say "File date" wherever the batch date shows
(calendar, Run dialog and plan, date details, History and Checks, Needs attention, schedule, settings, toasts), host
feeds "MIS date", through `batchDateTerm(kind)`; Monitoring's lists of both kinds say "date" in their headers ("Last 14
dates", "Date 30 Nov") and each row's strip and punctuality speak its own term.

**Review fixes (1 Dec).** Detect runs in a worker thread with a 10 s deadline (never on the API's event loop) and its
work is bounded (200 line shapes, 300 columns a line, 5,000 total blocks, 40 sum columns, date forms tried with an early
exit); the report detect routes wait 60 s in the web, the API's server read 30 s and detect 10 s under it. A labels kind
must name its lead label (the contract refuses one without; detect falls back to the first label of the kind's first
line), so blocks with no ruler between them stay apart; a block right after a total line isn't taken into the total; a
page header's values are cleared at the next page header, and a record keeps the values of where it started. A report
may declare `decimal` "," (detect finds it): values and total lines read with it. The separator and total-number scans are
plain loops (linear). `splitComposite` keeps a minus followed by a space as the number's sign ("1,234.00- CR");
`readDate` takes one or two digits for day and month in every form with separators. File feeds are due 1 to 7 days after
their File date (runs took dates up to yesterday, so 0 was refused; since 2 Dec 0 is allowed again: §19). `0099` refuses, naming the feeds, when a stored file
feed has an offset other than 0, and carries its rollback SQL in a comment; the new code never reads `offsetDays`, so a
spec stored before 0099 still runs (`file-feeds.test.ts`); stage 1's worker does read it, so it is stopped while 0099 runs.
Proposed specs measure 2.5 to 6.8 KB on the eight samples, far under the 64 KB body limit: no larger limit needed.

**Report date.** When a report's header prints its own date (`REP DATE`, `Tanggal Laporan`, `TANGGAL`, `SYS DATE`),
detect proposes that context value as the format's `reportDate`; each check stores it (`import_checks.report_date`,
information only, no pass / fail) and the date's details show it.

**File tab and wizard (owner, 1 Dec).** A file's column names are edited in the sample table's header (an input per
header, "Column N name", flagged when the error summary names it), with one line above the table: "These names are what
the mapping reads (row.<name>)"; the report editor renames in the header of its rows table. "Rows of a date" moved to
Table and mapping as **Preview a date** (rows as the table gets them, or as read). The File tab keeps the location (path,
ready wait, the due shown with a pointer to Settings, where it is edited), the server test listing and Read the file.

**Also:** a file server's connection retry logs "file server connection refused; trying again" (and "… opened after
refusals"), not "database".

**Left for later:** stage 3 (zip packages, `source_member`); several totals checks on one feed (MERCHTXNR's per-merchant
TOTAL and its FINAL TOTALS: one is chosen); the SCM5420 code sets (its DB / CR totals leave codes out: the owner names
which codes each figure counts; with the prototype's guessed sets 17 of 27 sections match); Excel files.

## 18. Stage 3 as built (1 Dec, not deployed)

Built: **zip packages** (§6) on a file feed's location: `location.package = { kind: "zip", member, take, encrypted }`
(`packages/shared/src/contracts/import-zip.ts`). The path names the zip; `member` is a name pattern with the same date
tokens and linear `*` as the path (`memberPatternProblem`, `resolveMember`: no leading `/`, no `..`, no backslash or
control character); `take` is `one` (exactly one member matches: one file → one table) or `all` (every matching member:
many files → one table); `encrypted` says the members need the zip's password. Several feeds on one package (many files
→ many tables) are simply several feeds whose locations name the same zip, each with its own pattern, format, table and
history. A delimited, fixed-width or report `read` is unchanged and applies to each member; a plain feed's spec, hash
and behaviour are unchanged (the billers' parity test still passes).

**The reader** (`apps/api/src/modules/imports/zip.ts`), Node's zlib and crypto only, no zip library: the end record (a
signature inside a comment skipped; the ZIP64 locator and end record), the central directory (ZIP64 extra fields for
sizes and offsets, the WinZip AES extra, UTF-8 or code page 437 names, a self-extractor's prefix), each member's local
header for where its data starts. Members are read where the zip lies, by offset (the kept file of a run, a temporary
copy for a screen, a sample's bytes in memory), streamed: decrypted, inflated (`createInflateRaw`) and handed to the
existing streaming readers (delimited and fixed width, report) a chunk at a time. Member names are only ever names:
nothing is extracted to disk. Passwords: **ZipCrypto** (its 12-byte header and check byte, the CRC's or, with a data
descriptor, the time's) and **WinZip AES-128/192/256, AE-1 and AE-2** (PBKDF2-HMAC-SHA1 with 1,000 rounds, the
two-byte password verifier, AES in counter mode with a little-endian counter, built on AES-ECB; the 10-byte HMAC-SHA1
authentication code checked at the member's end, compared in constant time; AE-1's CRC checked too). A wrong password
fails clearly ("The zip's password is wrong: it doesn't open the member …"); a ZipCrypto password that passes its
one-byte check by chance fails its CRC. PKWARE strong encryption, multi-volume zips and methods other than stored and
deflate are refused, named.

**Safety.** At most `ZIP_MEMBERS_MAX` (1,000) entries and a 16 MB central directory; a directory or member offset
outside the file, or a member name over 1,024 characters, refuses the zip; AES only with the encryption flag, method 99
and a valid AES field (a plain member's stray field changes nothing); a kept copy that can't be read is said as such,
never as a wrong password; directory entries skipped; a name
with a control character, a leading `/` or `\`, a drive letter or a `..` segment refuses the zip, as do two members of
one name (letter case ignored, as the pattern ignores it) and members whose bytes overlap (a zip bomb's shared stream).
While a member streams: past its declared size (a lying header), past `IMPORT_FILE_MAX_MB` for one member or four times
that for all the members a date reads, or growing more than `ZIP_RATIO_MAX` (500) times its compressed bytes after its
first megabyte, it stops as a zip bomb; one whose first bytes are a zip (whatever its name), or a matching member named
`*.zip`, is a nested zip, refused. Each refusal fails the date with its sentence; nothing is loaded.

**One download per date, shared** (`packages.ts`). Each feed has its own connection (owner rule), so "the same zip" is the
same engine, host, port, user and (SFTP) pinned host key, the same resolved path and the same File date: their SHA-256 is the package's key
(no server or user name on disk). A run always connects with its own secret, lists the location and waits for the size
to hold, as for a plain file; then, under the package's lock, it takes the copy another feed's run downloaded **in the
last 60 minutes** (one run window: a corrected zip sent later with the same size and second is downloaded again) when
that copy's server size and time are the ones it sees now and its bytes still hash to the SHA-256 recorded with it,
else downloads it with its own connection and records it. No credential, zip password or connection of one feed is used
for another: the cache holds only the bytes the server served, and each feed decrypts with its own password. Layout:
`IMPORT_FILES_DIR/.packages/<File date>/<key>/<sha256>/<zip name>` with a `.package.json` beside it (name, server size
and time, download time, bytes, hash); the feed's own kept copy (`<feed>/<date>/<sha256>/<zip name>`, what preview and
detect read later) is a hard link to it. The lock is a PostgreSQL session advisory lock (`tryImportPackageLock`, kind 7
of the two-key locks) taken without waiting, every 500 ms, on a connection reserved from the worker's pool for it, so
worker processes wait for one download and no transaction stays open meanwhile (a queue in the process comes first);
a run past its longest time stops waiting, and one that waited 30 minutes fails its date with "Another feed's run is
still downloading this zip …" (a run failure, not a connection failure); a connection whose unlock failed is closed,
never handed back to the pool. A zip without a server time (an FTP server without MDTM) isn't shared. A dry
run takes a valid shared copy as it is, else downloads into its own folder and keeps nothing. The janitor's purge
(worker, hourly) removes `.packages` files past `IMPORT_FILE_RETENTION_DAYS` like the feeds' own, leaving any date,
package or version folder touched in the last day (an old date's download under way).

**Reading a date's members.** The pattern resolved for the File date picks members by name; none, or several for `take:
one`, fails the date naming the zip's members. Each member is read on its own with a fresh reader (one card per member:
no state carried over), against its own totals (a report's) and the every-day check; any member that can't be read,
doesn't read like the format or fails its totals fails **the whole date for that feed**, after the claim and before
anything is written (history FAILED, "The member NPG_B.TXT: Total doesn't match …"). The other feeds on the package go
on. The rows cap (`IMPORT_FILE_MAX_ROWS`) counts every member together.

**`source_member`.** A package feed's rows carry the member they came from in the system column `source_member varchar`
(not mapped, written by the engine beside the mapped columns). A revision leaves it out of its compare: a row otherwise
the same keeps its old `source_member` (a member renamed, or the first revision after Prepare, doesn't mark every row
updated); a row updated for another column takes the new one. One dedupe key holding **different rows in two members**
fails the date on a first load too (keeping one would drop the other silently), naming the key and both members;
identical rows in two members are one row. A feed taking every member may put `source_member` in its dedupe key (Change
dedupe key; refused for any other feed) when each member holds its own rows; the failure says so. Create adds it to a package feed's table; Adopt accepts it (a nullable
varchar) on any table; a table without it is prepared as for revisions: **Prepare for zip members** (`POST
…/table/members`, `import.manage`, `import.table_members` in the activity log; idempotent, under the table's writer lock,
nullable without a default so no rewrite). A feed taking every member fails a date with "Prepare it under Table and
mapping" until then; one taking one member loads without it. `source_member` is reserved as a column name.

**History** (as import-biller's rows look): one row per feed per date; `file_name` = the zip and its members read, "PKG.zip:
A.TXT, B.TXT" (cut with "(+N more)" past 1,000 characters), `file_size` and `file_hash` = the zip's bytes and SHA-256,
`remote_path` and the server's size and time = the zip's. The same zip again is skipped as the same file; a changed zip
whose members give the same rows closes as "No change". The date's check keeps every member read
(`import_checks.members`, migration `0100_import_zip_packages`: `{ list, total }`, the first 200 members with name,
bytes, rows and own totals, and how many in all) and the totals of
several members as one result; the date's details and the run log show them.

**The password** (§10): stored in the feed's connection secret (`zipPassword`, encrypted with `DATA_ENCRYPTION_KEY` with
the server's password or key), never answered (`ImportFileConnectionDto.zipPassword` says only whether one is stored),
never logged, masked in the activity entry; null removes it; it stays only while the engine, host, port and user stay
(a change drops it unless typed again), and it is used only on files of the feed's own saved server: a test or detect
typed with fresh credentials gets only a password typed with them. A detect or preview may carry a password typed for
that read only.

**Detect, members, preview.** `POST /v1/imports/file-members` (typed server) and `…/feeds/:id/members` (saved feed: the
kept copy of an imported date, else its server), `import.manage`: the date's zip and its members from the central
directory (name, size, packed size, time, encryption, matches, why one can't be read), no member read, no password. The
detect routes (text and report, server or kept copy) take `location.package`, an optional `member` and `zipPassword`:
the member asked for, else the first the pattern picks, is the sample (its head, and its tail for a report), and `zip`
lists the members. A saved feed's kept zip is used only while the location as edited names the same file (same path, still a zip).
The API's mount is read-only, so a zip not kept yet is downloaded into a temporary folder of the API (bounded by
`IMPORT_FILE_MAX_MB` and the route's deadline) and removed with the answer; these routes (detect, members, preview) wait
a minute in the web (`REPORT_DETECT_DEADLINE_MS`), the API's own deadlines under it (30 s read, 45 s preview). A member's
sample is the whole member up to 8 MB, else its first 8 MB only (the inflater stops there; the detect says a total at
its end isn't in it). A sample picked on the computer
may be a zip (read whole, at most 10 MB; `member`, `pattern` in the query); a password-protected member is read from the
server instead (the password isn't sent from the computer). Preview a date reads the first 5 members, each up to 16 MB, as a run
does (rows with their member when the feed takes several, mapped as a run maps them, without `source_member`), says what
each gave and how many members there are in all.

**Screens.** Location: "The file is a zip", Members to read (with its example for a File date), How many members (One
member | Every matching member), "The zip has a password" with the Zip password (`PasswordInput`; stored = "leave empty
to keep it"), and List the zip's members for a File date (matching ones marked). Read the file names the member a sample
came from and reads another on request. Preview and the date's details list the members read; Table and mapping shows
"Zip members" and Prepare for zip members. The package editor loads with `next/dynamic` (ssr: false): `/imports/feeds/new`
stays at 292.8 kB of first-load JS.

**Tests.** `zip.test.ts` (stored, deflate, descriptors, ZIP64, prefix, ZipCrypto and AES 128/192/256 AE-1/AE-2 right and
wrong, tampering, every refusal) on synthetic zips from `test/helpers/zip-writer.ts` (an independent writer, checked
against Python's zipfile, unzip and 7-Zip); `packages.test.ts` (guards, the password's storage, the three shapes through
the FTP and SFTP test servers, the shared download, a member failing its totals, passwords, bombs, nested, duplicates,
traversal names, members, detect, a computer sample, preview, Prepare for zip members).

**Left for later:** a password for a zip picked on the computer; a zip inside a zip; methods other than stored and deflate
(deflate64, bzip2, LZMA, zstd); sharing a download between feeds signed in as different users (each downloads its own).

## 19. Due day 0 (owner, 2 Dec)

A file feed's `due.days` may be **0**: the file named for File date D arrives on D itself (MERCHTXNR: the file named
02122026 arrives on 2 Dec and holds 1 Dec's transactions). The billers keep `days: 1`; host feeds are unchanged (MIS
date D is due on D + 1, their dates stop at yesterday).

- **One rule for the newest date.** `latestBatchDate(spec, today)` (`packages/shared/src/import-files.ts`; the API's
  `latestDateOf(spec, now)` in `rules.ts`): today (WIB) for a file feed with `due.days` 0, else yesterday. Everything that
  stopped at yesterday stops at it: the run plan and POST …/run (a date after it is 400), the scheduler's pending dates
  (`runPending`: today's date is looked for, not ready until its file is there), Monitoring's snapshot (each feed's dates
  end at its own latest date: its state, the 14-date strip, punctuality, Needs attention's missing / late / failed /
  file changed), the feed's calendar (its newest day, "not due yet" after it, the default month).
- **Before its due time** today's date is Waiting (or Not ready after a look that found no file), never Missing: the
  same `dateState` rule as D-1's, against `dueOf(D, due)` = D at the due time plus the grace.
- **Monitoring's summary** counts each feed at its own latest date (yesterday's, or today's for a feed due on its File
  date). Chosen over keeping one D-1 for every feed because a due-0 feed's yesterday is no longer its newest date: counting
  it there would call a feed complete while today's file is still owed. `ImportMonitoringDto.date` is that date when
  every feed's is the same (the card says "Date 1 Dec", as before), else null and the card says "Latest dates".
- **Transaction dates read** (information only). Each check that mapped rows stores, per `date` column of the feed's
  table, the earliest and latest value among them (`import_checks.dates`, migration `0104_import_check_dates`; computed
  in memory from the mapped rows by `dateSpans`, no extra query, kept per check so a revision's file is described as it
  was). Chosen over reading the stg rows back at open time: the rows are revised later, a table may lack a recognisable
  business date column, and the stored span costs nothing at load. The date's details say "File date 2 Dec ·
  transactions 1 Dec" (a range "30 Nov – 1 Dec"; several date columns each named).
- **Screens.** The Due day field takes 0 to 7 ("0 when it arrives the same day as its File date"); the schedule says
  its runs take dates "up to today"; the calendar says which date is the newest.

## 20. The file's own values in the mapping (owner, 2 Dec)

A file feed's mapping reads the file itself besides its rows, as `file.<key>` (`FILE_MAPPING_VALUES`,
`packages/shared/src/import-files.ts`), each a text value like `row`'s, "" (loaded as NULL) when there is none:

| Value | What it is |
| --- | --- |
| `file.date` | The File date the file is loaded for, `YYYY-MM-DD`, as `parse_date` writes a date. |
| `file.name` | The file's name on the server; for a zip package, the zip's name. |
| `file.member` | The zip member the row was read from; NULL when the file isn't a zip. |
| `file.reportDate` | The date a print report's header prints (Report date under Read the file); NULL without one. |

- **One compiler, two kinds.** `compileMapping(expr, kind)` (`apps/api/src/modules/imports/mapping.ts`): a file feed's
  compiler declares `file` as a record of exactly these keys (cel-js schema), so `file.dat` is refused when the mapping
  is compiled, naming the four; a host feed's has no `file` and refuses it ("read only in a file feed's mapping"). Every
  place a mapping runs passes the feed's kind: the spec check on save and on an edited spec's preview, a run's load and
  revision, a dry run, Preview a date (a saved feed's File tab and the wizard's), and the host compare (host only).
- **Where the values come from.** The run's own read: the date it loads, the name it listed on the server (the zip's
  for a package), each member's name on its own rows, and each file's (each member's) report date. Preview a date reads
  the same, from the server or the kept copy.
- **Revisions.** The values are mapped columns like any other, so a revision compares them on the dedupe key: the same
  file sent again changes nothing; a zip whose member was renamed updates the column that reads `file.member` on every
  row (unlike `source_member`, which a revision leaves out of its compare, §18). A feed that wants a renamed member to
  change nothing doesn't map `file.member`.
- **Screens.** In Table and mapping a file feed's Source offers "The file itself" (File date, File name, Zip member,
  Report date, each with its expression); the Expression help lists them, one line each; a column named like one
  (`file_date`, `report_date`, `zip_member`, …) without a source is offered it in one press. A host feed offers none.

## 21. Rows to load (owner, 8 Dec)

MERCHTXNR01's QR rows have no auth code and its key has no other column that tells them apart; SCM5420H_01 prints many
transaction codes and the recons read one; BIN lists come next. The owner asked for rules that keep or leave out rows,
with several conditions, decided at the feed and not only in the sources.

- **The setting.** Two lists on a file feed's spec (`import-row-rules.ts`), at most 20 rules each: `keepOnly` (a mapped
  row is loaded only when every rule holds) and `leaveOut` (a row is left out when any rule holds). A rule is a column
  of the table, a condition and its values: is empty / is not empty; is one of / is not one of; starts with / doesn't
  start with (BINs of any length); ends with / doesn't end with; contains / doesn't contain (each a list of up to 500
  values, any one counts); and, for a number or a date column only, is greater than / at least / less than / at most /
  between. Text compares trimmed, in any case; numbers as numbers; dates as YYYY-MM-DD; an empty value or one that
  isn't a number or date never holds for an order condition. Saved with the table and mapping (panel "Rows to load"
  under Table and mapping); the save refuses a column the table doesn't have, an order condition on text, a value
  that doesn't fit and a rule without a table.
- **In a run.** A row the rules keep out is not loaded: it is left out before validation and before the dedupe key is
  read, so rows the feed doesn't keep neither clash on the key nor fail a required column. The check's sentence counts
  them by reason, in the rule's words ("2 left out (auth_code is empty)", "120 left out (tran_cde is not one of
  1005)"); the date's row count stays the rows read.
- **A date read again** compares only the rows kept: a row loaded before and now left out is marked deleted, as any
  row the file no longer gives. A file identical to the imported one is still skipped as before, so a rule added later
  reaches the dates already loaded only when they are revised (MERCHTXNR01's 414 QR rows of 1–8 Dec were removed by
  hand on 8 Dec; no source record held one).
- **Preview a date** counts the rows the rules keep out over the whole file and lists only the kept ones as the table
  gets them.
- Code: `excludedBy`, `ruleProblem` (`packages/shared/src/import-row-rules.ts`), the run's load (`engine.ts`),
  `mapFileRows` (`preview.ts`), the save check (`spec-check.ts`), `RowsToLoadEditor`
  (`apps/web/src/features/imports/rows-to-load.tsx`); tests `modules/imports/tests/integration/rows-to-load.test.ts`,
  `import-row-rules.test.ts`, `file-model.test.ts`.
