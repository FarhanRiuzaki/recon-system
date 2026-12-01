# Source lookups: filter or complete a source's rows from another database

Status: **draft for the owner's review** (1 Dec 2026). Agreed in discussion the same day; nothing built yet.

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
      SELECT k.auth_code, k.card_number, k.amount, MAX(t.auth_by) AS auth_by
      FROM :keys k
      JOIN dbo.auth_log t
        ON t.auth_code = k.auth_code AND t.card_number = k.card_number AND t.amount = k.amount
      GROUP BY k.auth_code, k.card_number, k.amount
    required: true                        # no match = the row is skipped (decision 4); false = the columns read null
keep:
  - lookup.otorisasi.auth_by == "S"       # the existing Keep conditions, now able to read lookup values
mapping:
  authorised_by: lookup.otorisasi.auth_by # and the mapping too
```

- `:keys` stands for the batch's keys as a table with the `as` column names. The app fills it with **bound parameters**
  (`(VALUES (@p1, @p2, @p3), …) AS k(auth_code, card_number, amount)` on SQL Server, the same with `$n` on
  PostgreSQL), never with text spliced into the SQL.
- The answer must carry every `as` column, so each answer row joins back to its stg row. Its other columns become
  `lookup.<name>.<column>`.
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
- **Read-only execution**: on PostgreSQL in a `READ ONLY` transaction; on SQL Server inside a transaction that is
  always rolled back. The lookup connection should use a **read-only account**, and the form says so.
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

## 8. Open points

1. The limit of **3 lookups per source** and **500 rows per batch**: enough?
2. Should a **lookup connection be shared** between sources of the same space (one place to change a password), or
   stay one per lookup? Proposal: one per source version's lookup for now, as the source connection is today.
