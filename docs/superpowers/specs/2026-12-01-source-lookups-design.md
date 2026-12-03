# Source lookups: filter or complete a source's rows from another database

Status: **built** (2 Dec 2026, review fixes and the owner's mutable-source rule the same day), not deployed. Approved by the owner on 1 Dec with the answers to §8 below; what was built is in §9.

## 1. Why

A source pulls the rows of an Import feed's stg table (or a file, or another database). The owner needs two things it
can't do today:

1. **Filter**: pull only the transactions that another database confirms. Example: a transaction is pulled only when
   the authorisation table in another database, found by **auth code + card number + amount**, says `auth_by = 'S'`;
   otherwise it is skipped.
2. **Complete fields**: take a value the stg row lacks from the other database (a merchant name, an authoriser, a
   branch).

## 2. Decisions (owner, 1 Dec)

1. **Live lookup, no copy.** The source queries the other database's table directly at pull time. No reference table
   is copied into the app, and no extra Import feed is needed ("langsung nembak ke table tujuan").
2. **Checked per transaction**, by a key of one or more of the row's values (auth code + card number + amount).
3. **By a query, not only a form.** The user may write the lookup as SQL against the other database, like a linked
   server but without one: the app runs the query there and joins the answer back to the rows. A form builds the same
   query for simple cases.
4. **No match = skip.** A row without a match, or whose match fails the condition, isn't stored. It is counted in the
   pull's log. There is no hold and no retry: the other side's data is DWH data and doesn't arrive late. A transaction
   wrongly left out shows up as unmatched in the recon and is fixed with the source's rollback and a pull again (not
   possible on a signed-off date, which is final).
5. **Several rows for one key** are the query's business (`MAX`, `EXISTS`, `GROUP BY`). The app refuses an answer with
   more than one row per key rather than pick one.
6. Target databases: **PostgreSQL and SQL Server** for now. The other side indexes the key columns (the owner will ask
   for it).

## 3. In a source version

A source version may name up to **3 lookups**. Each is part of the versioned spec, so it is made, checked and approved
like any other change (maker-checker), and the pull of a version always uses that version's lookups.

```
lookups:
  - name: otorisasi                      # used as lookup.otorisasi.<column>
    connection: <the lookup's own connection>      # PostgreSQL or SQL Server, stored like a source's
    keys:                                 # the row values sent, in order: the :keys columns
      - { as: auth_code,   from: row.auth_code }
      - { as: card_number, from: row.card_number }
      - { as: amount,      from: row.amount }
    query: |
      SELECT k._k, MAX(t.auth_by) AS auth_by
      FROM :keys k
      JOIN dbo.auth_log t
        ON t.auth_code = k.auth_code AND t.card_number = k.card_number AND t.amount = k.amount
      GROUP BY k._k
    required: true                        # no match = the row is skipped (decision 4); false = the columns read null
keep:
  - lookup.otorisasi.auth_by == "S"       # the existing Keep conditions, now able to read lookup values
mapping:
  authorised_by: lookup.otorisasi.auth_by # and the mapping too
```

- `:keys` stands for the batch's keys as a table with the `as` column names. The app fills it with **bound parameters**
  (`(VALUES (@p1, @p2, @p3), …) AS k(auth_code, card_number, amount)` on SQL Server, the same with `$n` on
  PostgreSQL), never with text spliced into the SQL.
- `:keys` also numbers its rows in a column `_k`; the answer must carry `k._k` back, so each answer row joins back to
  its stg row (on the number, never on the key values, which SQL Server may compare without case or trailing spaces).
  Its other columns become `lookup.<name>.<column>`. (Changed 2 Dec, review fix 5: it first joined on the `as` columns.)
- `from` is a CEL expression over the row after `derive`, so a key may be cleaned first (trim, pad, scale an amount).
- **The form mode** (pick the table, the key columns, the columns to bring, an optional condition) writes this same
  query. The user can switch to SQL and edit it; going back to the form is offered only while the SQL is still what the
  form wrote.

## 4. At pull time

1. Rows are read and `derive` runs, as today.
2. For each batch of rows (up to 500, and fewer on SQL Server so that keys × key columns stay under its 2,100
   parameter limit), each lookup runs **one query** with that batch's distinct keys.
3. Each row gets its lookup values (or none). A `required` lookup without a match skips the row. Then `keep` and the
   mapping run with `lookup.*` available.
4. **Counted and visible**: pulls and files record `lookup_skipped` (rows left out because a required lookup found
   nothing) beside the rows left out by `keep`. The pull log says "N rows had no match in lookup otorisasi; N rows
   left out by the conditions".
5. **Traceable**: the lookup values a stored row used are kept with its raw row, so "why was this transaction pulled,
   and with what authoriser" can be answered later, even if the other database changes.
6. **A failed lookup query fails the pull** (connection refused, timeout, a SQL error, more than one row for a key, a
   missing key column). Nothing of that batch is stored, and the cursor doesn't move, so the next pull tries again.
   A failure never counts as "no match".
7. Rollback and pull again re-run the lookup as it stands then.

## 5. Safety

- **SELECT only.** The query must be one statement starting with `SELECT` or `WITH`. `INSERT`, `UPDATE`, `DELETE`,
  `MERGE`, DDL, `EXEC`, `SELECT … INTO`, several statements, comments that hide a second statement and temp-table
  writes are refused when the version is saved and again before every run. This also applies when the target is the
  DWH (the DWH is SELECT-only for every project).
- **Read-only execution**: on PostgreSQL in a `READ ONLY` transaction. SQL Server (the DWH) is sent nothing but the
  checked SELECT: no `BEGIN`, `ROLLBACK`, `SET` or `COMMIT`, not even in a transaction rolled back (the user's global
  DWH rule, 2 Dec); there the strict check is the protection. The lookup connection should use a **read-only account**,
  and the form says so.
- **Bounded**: a per-query timeout (default 30 s on the worker), the batch size, and a cap on answer rows (at most one
  per key sent).
- The connection's secret is encrypted, never answered or logged, and reused only for the same engine, host, port,
  database and user (the Sources rule, REC-F2a). Testing a lookup counts against the existing connection-test limit
  (20 a minute per user).
- Values never appear in the activity log or the pull log; only counts and key column names do.
- **Space**: a lookup and its connection belong to the source's space (row level security, like `source_connections`).

## 6. Screens

On the source version wizard, after **Conditions**: a **Lookups** step.

- Add a lookup: name, connection (engine, host, port, database, user, password, Test), mode **Form | SQL**, the keys
  (each a row column or expression), required yes or no.
- **Test on the sample**: runs the lookup for the preview's sample rows and shows each row with its lookup values,
  marked kept or skipped, and the counts.
- **Conditions and mapping** can pick `lookup.<name>.<column>` like any field.
- The version diff and the review step show the lookups, their query and their connection (without the secret).
- The pull history and the file list show the lookup-skipped count. The Today / health views count a pull whose lookup
  failed as a failed pull.

## 7. Build notes

- **Owner module: `sources`.** The spec gains `lookups`, and the lookup connections are a new space-owned table with
  row level security. Ingest runs the lookups through the sources module's index; module boundaries stay as they are.
- The existing connectors (`ingest/connectors`, PostgreSQL and SQL Server) are reused for the lookup queries, with the
  pg_hba retry and refusal counting.
- **Applies to every source kind** (database, Import stg, file), opt-in per source version. A source without
  lookups behaves exactly as today, in every space.
- Tests:
  - both engines;
  - the `:keys` binding with 1–5 key columns;
  - the SQL Server parameter limit;
  - required vs optional;
  - several rows for one key refused;
  - a failed query leaving the cursor;
  - SELECT-only refusals (each statement kind);
  - read-only execution;
  - the traceability of raw rows;
  - counters;
  - the guards on new routes;
  - a source without lookups unchanged.

## 8. Open points (answered by the owner, 1 Dec)

1. **3 lookups per source version**, batches of **500 rows** (fewer on SQL Server so that keys × key columns stay under
   its 2,100 parameters, with a margin: 2,000).
2. **One connection per lookup**, as the source connection is: not shared between sources.

## 9. Built (2 Dec)

- **Contract** (`packages/shared/src/contracts/sources.ts`, `packages/shared/src/lookups.ts`): `SourceSpec.lookups`
  (optional, nothing defaulted, so a spec without lookups parses and hashes as before), each `{ name, connection, keys:
  [{ as, from, type? }] (1–5), query, columns, required, form? }`. `lookup.<name>.<column>` is a field to `keep` and the
  mapping (a `{ field }` ref, or `lookup.<name>.<column>` in a mapping CEL expression); not to the match key. On a
  mutable source a row that stops passing voids its record (see "Mutable sources" below). A key's `type`
  (text, whole number, decimal, date) is how it is bound: `CAST($n AS bigint)` …, text as `varchar(8000)` on SQL Server
  (nvarchar when a value needs it) so a varchar index still seeks.
- **Lookup connections**: table `lookup_connections` (sources module; space-owned, forced RLS with the one space policy,
  migration `0101_source_lookups.sql`), secret encrypted as `source_connections`. Routes `POST …/sources/{id}/lookup-
  connections` (201, `source.lookup_connection_create` with engine and options only) and `POST …/lookup-connections/test`
  (the source tests' 20 a minute), guard `connectSource`; a password left out only with `from` = a connection of the same
  source with the same engine, host, port, database and user (REC-F2a). A draft that changes a connection gets a new one,
  so the published version keeps its own until the draft is approved. `SourceDto.lookupConnections` answers the
  connections the draft and the published version name (their server to source admins and config checkers, never the
  password).
- **Lookups are a source admin's**, as the input is: a config maker saves them as they are (400 otherwise).
- **SELECT only** (`checkLookupSelect`, `ingest/connectors/dialect.ts`, over `select-check.ts`, see the review fixes):
  `:keys` exactly once and `k._k` answered; at every save (400 `Check lookups.N.query: …`) and again for every batch. WITH
  is refused on SQL Server (the answer is read through a subquery). Execution: PostgreSQL in its READ ONLY transaction
  (as every connector statement); SQL Server gets the checked SELECT alone (`connectors/mssql.ts`). Each lookup's `timeoutSeconds` per query
  (see "Query timeout" below).
- **At run time** (`ingest/lookup.ts`): typing, the conditions on columns and computed columns, the computed columns,
  then each lookup once per batch of distinct keys (500, SQL Server fewer), then the conditions on lookup values and
  the mapping. Answers are read as text as a pull reads its rows; keys are compared in one spelling (`0012` = `12`). A
  missing column, a key not sent, two rows for one key, a SQL error or a timeout fail the run with "Lookup <name>: …":
  a pull's page is not written and the cursor stays (the pull is failed, never paused); a file is not recorded and is
  read again at the next scan (its transaction is kept alive while a lookup runs); a snapshot fails and the active one
  stays. A row whose key value isn't of its type is quarantined; an empty key value is no match.
- **Counted and kept**: `source_pulls.lookup_skipped`, `source_files.lookup_skipped` (left out by a required lookup;
  `left_out` keeps counting the conditions only), `raw_rows.lookups` (the values a stored row used). Snapshots don't
  count them apart (as they don't count rows left out by conditions).
- **Web**: a fourth wizard step, **Lookups** (optional, empty by default, loaded on demand), between Fields and mapping
  and Review: name, connection (engine, host, port, database, user, password, TLS, Test, Use this connection, the
  read-only note), keys, Form | SQL (back to the form only while the SQL is the form's), skip rows without a match, what
  each column fills (an attribute or a core field), and Test on the sample (each sample row's values and what became of
  it). Rows to load offers `lookup.<name>.<column>`; the review step and the version diff list the lookups ("No
  lookups" otherwise); pull history and the files list show the rows with no lookup match only when there are some.
- **Review fixes (2 Dec)**, after an independent review:
  1. SELECT only is now read token by token for both dialects (`ingest/connectors/select-check.ts`), for a database
     source's own SELECT and for lookups alike: quoted names (`"…"`, `[…]`), literals with `''`, `N'…'`; refused: any
     comment, `$`/E-/U&-quotes, Oracle's `q'…'`, a backslash in a literal, variables, anything unterminated, a `;`, a
     second top-level SELECT (SQL Server runs one without `;`), parentheses closing below zero or left open, a CTE that
     isn't a SELECT, and a much larger denylist of statement words and server functions (DISABLE, ENABLE, WRITETEXT,
     COMMIT, BEGIN, SET, DECLARE, WAITFOR, BULK, DBCC, COPY, `xp_`, `sp_`, `dblink`, `pg_advisory`, `lo_`, `nextval` …),
     matched on tokens, quoted names included. Comments stay refused (as before) rather than read. SQL Server is sent
     nothing but the checked SELECT, one parameterised request per call, as before: a rolled-back transaction wrapper
     was tried and removed the same day (BEGIN, ROLLBACK, SET and COMMIT aren't SELECTs, and the DWH may get only
     SELECTs), so on SQL Server this check, with a read-only login, is the protection.
  2. Parameters (`:keys`, `:business_date`, `:julian_mis_date`) are bound on tokens, never inside text or a quoted name.
  3. A required lookup finding none of 20 or more keys of a batch fails the pull or file (its table empty or reloading).
  4. A key value the other database's type can't hold (bigint, year 1–9999, decimal(38,10) on SQL Server, varchar 8,000 /
     nvarchar 4,000) quarantines its row only.
  5. The join back is on `_k`.
  6. A mapping expression giving null quarantines as before, unless it reads `lookup.*` in a spec with lookups.
  7. A mutable source with lookups hashes its rows with their lookup values (another answer on a re-read is a new
     version); an immutable one keeps the raw row's hash, since its records are never replaced and another answer would
     only add the transaction twice. The business date can't come from a lookup.
  8. The live preview never runs lookups; Test on the sample does (`lookups: true`, the connection tests' 20 a minute). A
     file whose lookup fails is recorded failed and read again after 15 minutes, then hourly (`source_files.attempts`,
     `retry_at`, migration 0102). A file's lookups all run before its write transaction (the answers kept for the run),
     so no transaction is held open on another database.
  9. Lookup servers (host, port, database, user) are answered to source admins and config checkers only.
  10. A pull row counts only its own source database's refusals; a lookup's are logged.
  11. Lookup connections no version names any more (and older than an hour) are deleted when a version is approved;
      those a retired version names stay with it, so its page still says where it asked.
- **Mutable sources (owner, 2 Dec)**: conditions and required lookups are allowed on rows that can change. A row read
  again that no longer passes them, whose key has a current record, voids it as a deleted row does (a tombstone raw
  row with `void_reason` `conditions`, `superseded_by`, day counters, `onRecordChanged`); the recon closes its items
  "Source row no longer passes the source's conditions" and reverses matches as for a deletion (manual ones by the
  deletion rule). The void counts in the pull's or file's `deleted` (no new counter). A signed-off date's row is
  quarantined as final. Passing again later, it counts again as a new version. A key with no record is skipped as
  before. Rollback restores voided records as it does deleted ones.
- **Query timeout (owner, 3 Dec)**: a lookup's optional `timeoutSeconds` (whole seconds, 5–300; left out = 60 s, nothing
  written into a stored spec, so a version saved before it keeps its hash) is part of the versioned spec (maker-checker
  as the rest), set in the Lookups step ("Query timeout", under the query) and shown in the review step and the version
  diff. It bounds each query of the lookup (its columns described, each batch), timed on the client
  (`ingest/lookup.ts`): past it the run fails with "Lookup <name>: The lookup didn't answer within N s. Raise its
  timeout under Lookups, or make the query faster (index the columns it matches on)." The connector's own statement
  timeout is 2 s more (PostgreSQL: statement_timeout in its READ ONLY transaction; SQL Server: the driver's
  requestTimeout, still nothing sent but the checked SELECT). The spec's default wins on the worker: the former
  `LOOKUP_TIMEOUT_MS` setting is gone. Lookups run outside every transaction on the worker's pool, so
  `JOB_STATEMENT_TIMEOUT_MS` and idle-in-transaction don't bound them; a pull's job may run 1,800 s (pg-boss
  `expireInSeconds`), far past one query at 300 s. Test on the sample waits `min(timeoutSeconds, 60)` a query, 58 s in
  all (`LOOKUP_TEST_DEADLINE_SECONDS`), just under the web's 60 s for the preview route (as the report detect routes) (`LOOKUP_TEST_DEADLINE_MS`,
  `packages/shared/src/body-limit.ts`). The API server's `idleTimeout` is 70 s (`API_IDLE_TIMEOUT_SECONDS`,
  `kernel/config.ts`): Bun's default 10 s cut every quiet answer past 10 s, a slow lookup's test and a report detect alike.
- **The database's own words (owner, 3 Dec)**: a query a source or lookup database refuses is no longer only "The
  database refused the query (42703)." The server's own message rides along apart from that sentence
  (`ConnectorError.serverText`, `ingest/connectors/server-text.ts`), for a query's error only (never a connection,
  login, TLS or timeout error): PostgreSQL's message, position and hint, SQL Server's message and line, MySQL's
  `sqlMessage`, Oracle's first line; never `detail`, `where`, the SQL or the server's name. Sanitised: one line, the
  connection's host, user and password masked, a quoted value masked (`"***"`) while a name the database quotes stays
  (`column "k.tid"`, `Invalid column name 'tid'`), digit runs of 6 or more masked, 300 characters at most. A position
  or line is told against the person's own query, not the SQL sent (wrapped, `:keys` bound). It is shown where a
  source admin or config maker acts: the connection and query tests, the Fields and mapping preview, Test on the
  sample and the lookup connection test ("Lookup status: The database refused the query (42703): column t.nope does
  not exist, at character 14."). A pull's, file's or snapshot's stored failure keeps the sentence and the code only:
  space members and the spaces a source is shared to read it (AGENTS.md §3). No log line carries it.
- **Count all rows (owner, 3 Dec)**: under Test on the sample, a funnel of a database source's rows over all its data,
  not the sample: rows in the table (table mode: the table read; query mode: the one table the top-level FROM names,
  `fromTableOf`, else left out with why: a join, a list, a subquery, a set operation, a WITH, a function), after the
  query (its WHERE), of one business date when asked, then each row through the pipeline as a pull reads it
  (`ingest/funnel.ts` `tallyRows`): deleted at the source, left out by Rows to load before the lookups, skipped by each
  lookup in order, left out by Rows to load on lookup values, quarantined, kept; each row counted once. Steps 1 and 2 are
  `SELECT COUNT(*)` over the table or the checked query (`countSql`), SELECT-only like every read (READ ONLY on
  PostgreSQL, nothing but the checked SELECT on SQL Server). It runs as a background job on the worker (queue
  `sources.count`, never retried, stopped after 3 h), on the worker's connectors: each lookup under its own
  `timeoutSeconds`. Kept in `source_counts` (sources module; space-owned, forced RLS, one queued or running per version
  by a partial unique index; purged by the janitor 24 h after its start: `purgeCounts`), chosen over pg-boss output so
  the result is read under the space's RLS with the version, and outlives pg-boss's retention rules. Limits: 200,000
  rows (refused before any row is read), one business date (a watermark source's mapped date, before any lookup; a
  snapshot's query date), 10 starts an hour per user, one at a time per version (a count whose job is gone ends as
  stopped). Routes `POST`/`GET …/versions/{versionId}/count` (the preview's roles and rules). Nothing is written but the
  count's own row. The web's Count all rows (`steps/count-panel.tsx`, `count-model.ts`): progress while it runs (rows
  read of the query's), the funnel as stat tiles with the drop from each step, the last finished count kept on screen
  while a new one runs or after one fails; the sample rows keep their outcome filter.
- **Tests**: `apps/api/src/modules/ingest/tests/unit/select-check.test.ts` (every attack refused on both paths, valid
  queries accepted), `apps/api/src/modules/ingest/tests/unit/lookup.test.ts` (each SELECT-only refusal, the binding for 1–5
  keys on both engines, SQL Server's batches of ≤ 2,000 parameters, the join back, required/optional, the rolled-back
  path), `ingest/tests/integration/lookups.test.ts` (PostgreSQL end to end: counters, raw-row values, failures leaving the
  cursor, read-only execution, batches, files, a source without lookups), `sources/tests/integration/lookups.test.ts`
  (routes, guards, RLS, save checks, the preview, a version without lookups drafted, approved and pulled as before), and
  the shared and web tests. SQL Server is exercised through a stand-in driver (no SQL Server in the test setup).

