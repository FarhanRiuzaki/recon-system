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
lock, the scheduler, the calendar and Run (load / retry / revise / held / signed off), revisions by dedupe key (uuid
kept, soft delete), the signed-off guard and Monitoring. What is new is **where the rows come from**:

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

- A **path template** with date tokens of the MIS date (or the file date, D + n): `/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt`,
  `/out/H2HBM-{ddMMyy}_*.txt`. A `*` allows the unknown part of a name (sequence numbers, times:
  `CXRM010_MD{ddMMyyyy}*.TXT`); several matches are all taken (§6 *many files*), or refused when the feed expects one.
- **File date ↔ MIS date**: an offset in days (the file of D is named D + 1, as SCM5420 and CXRM010 are), shown with an
  example on the form ("MIS 3 Oct 2026 → CXRM010_MD04102026*.TXT").
- **Ready** = the file exists and its size didn't change between two looks a minute apart (a file still being
  uploaded is never read half). An empty file is a real file (0 rows), as in import-biller.
- **Due** and grace as for DB feeds; Monitoring's late / missing states apply unchanged.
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
  dedupe key, changed rows updated in place, new added, missing soft-deleted; a signed-off date is refused (final).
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
  1. Connection and location (path template, date offset, the server's matching files listed for a chosen date);
  2. Package (when zipped: password, member pattern, the members of a chosen date's zip);
  3. **Read the file**: detect on a sample, the marked-up preview, record kind, columns (rename, split, merge on a
     ruler over the sample), dates, fill-down;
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
