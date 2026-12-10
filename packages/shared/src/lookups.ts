// Source lookups (spec docs/superpowers/specs/2026-12-01-source-lookups-design.md): a source version asks another
// database, per row, by a key of the row's values, and filters or completes the row with the answer. The limits and
// names a client form needs, and the SQL the form mode writes. Zod-free for client code.

/** The engines a lookup may query (spec §2 decision 6). */
export const LOOKUP_ENGINES = ["postgres", "mssql"] as const;
export type LookupEngine = (typeof LOOKUP_ENGINES)[number];
/** At most this many lookups per source version (owner, 1 Dec). */
export const LOOKUPS_MAX = 3;
/** Key columns per lookup. */
export const LOOKUP_KEYS_MAX = 5;
/** Columns a lookup brings at most. */
export const LOOKUP_COLUMNS_MAX = 30;
/** Rows of one lookup query at most (owner, 1 Dec); SQL Server sends fewer (lookupBatchSize). */
export const LOOKUP_BATCH = 500;
/** SQL Server takes at most 2,100 parameters per request; a lookup keeps keys × key columns under this, a margin left. */
export const MSSQL_PARAMS_MAX = 2000;
/** How a key value is sent: as text, a whole number, a decimal number or a date (yyyy-mm-dd). */
export const LOOKUP_KEY_TYPES = ["text", "integer", "decimal", "date"] as const;
export type LookupKeyType = (typeof LOOKUP_KEY_TYPES)[number];
export const LOOKUP_KEY_TYPE_LABEL: Record<LookupKeyType, string> = { text: "Text", integer: "Whole number", decimal: "Decimal number", date: "Date" };
/** A lookup's name, a key's `as` name and a column it brings: lower case a-z, 0-9 and _, starting with a letter. */
export const LOOKUP_NAME = /^[a-z][a-z0-9_]{0,31}$/;
export const LOOKUP_IDENT = /^[a-z][a-z0-9_]{0,62}$/;
/** A column of the lookup table as the form names it (unquoted in the SQL it writes). */
export const LOOKUP_TABLE_COLUMN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** The placeholder the query names for the batch's keys. */
export const KEYS_PLACEHOLDER = ":keys";
/**
 * A lookup's query timeout (`timeoutSeconds`, owner 3 Dec): how long one batch of up to LOOKUP_BATCH rows may take, on a
 * pull, a file and a snapshot alike; left out it is the default (nothing is written into a stored spec, so a version
 * saved before the setting hashes as it did).
 */
export const LOOKUP_TIMEOUT_DEFAULT_SECONDS = 60;
export const LOOKUP_TIMEOUT_MIN_SECONDS = 5;
export const LOOKUP_TIMEOUT_MAX_SECONDS = 300;
/** Test on the sample waits at most this long for one lookup query, whatever its timeout (min(timeoutSeconds, this)). */
export const LOOKUP_TEST_SECONDS = 60;
/** The query timeout of lookup `l`: its own, else the default. */
export const lookupTimeoutSeconds = (l: { timeoutSeconds?: number }): number => l.timeoutSeconds ?? LOOKUP_TIMEOUT_DEFAULT_SECONDS;
/** Why `n` can't be a lookup's query timeout, or null. */
export const lookupTimeoutProblem = (n: number): string | null =>
  Number.isInteger(n) && n >= LOOKUP_TIMEOUT_MIN_SECONDS && n <= LOOKUP_TIMEOUT_MAX_SECONDS ? null : `Enter ${LOOKUP_TIMEOUT_MIN_SECONDS} to ${LOOKUP_TIMEOUT_MAX_SECONDS} seconds.`;

/** How often `:keys` stands in the code of `q`, string literals left out (a literal holding the text isn't the placeholder). */
export const keysPlaceholders = (q: string): number =>
  q.split(/('(?:[^']|'')*')/).filter((_, i) => i % 2 === 0).join("''").match(/(?<!:):keys\b/g)?.length ?? 0;

/** How often `:business_date` stands in the code of `q`, string literals left out: a Ready when saved before 10 Dec may name it. */
export const businessDatePlaceholders = (q: string): number =>
  q.split(/('(?:[^']|'')*')/).filter((_, i) => i % 2 === 0).join("''").match(/(?<!:):business_date\b/g)?.length ?? 0;
/**
 * What a pull says while a lookup's data isn't there yet (owner, 9 Dec: its Ready when answered no row): nothing was
 * read, the next pull checks again. `date` only for a check that still names `:business_date` (the date it was sent).
 */
export const lookupWaitingText = (name: string, date?: string) =>
  date === undefined
    ? `Waiting for lookup ${name}: its Ready when check found no row yet. Nothing was read; the next pull checks again.`
    : `Waiting for lookup ${name}: its data for ${date} isn't there yet. Nothing was read; the next pull checks again.`;

/** Rows per lookup query for `engine` with `keyColumns` key columns: 500, fewer on SQL Server (2,100 parameters). */
export function lookupBatchSize(engine: LookupEngine, keyColumns: number): number {
  if (engine !== "mssql") return LOOKUP_BATCH;
  return Math.max(1, Math.min(LOOKUP_BATCH, Math.floor(MSSQL_PARAMS_MAX / Math.max(1, keyColumns))));
}

/** The field a keep condition or the mapping reads for column `column` of lookup `name`. */
export const lookupField = (name: string, column: string) => `lookup.${name}.${column}`;
const FIELD = /^lookup\.([a-z][a-z0-9_]{0,31})\.([a-z][a-z0-9_]{0,62})$/;
/** `lookup.<name>.<column>` split, or null for any other field name. */
export function lookupFieldOf(field: string): { name: string; column: string } | null {
  const m = FIELD.exec(field);
  return m ? { name: m[1]!, column: m[2]! } : null;
}

/** A lookup as a source version names it (the contract's SourceLookup, zod-free). */
export type LookupLike = {
  name: string;
  keys: { as: string; from: string; type?: LookupKeyType }[];
  query: string;
  columns: string[];
  required: boolean;
  timeoutSeconds?: number;
  form?: LookupForm;
};

/**
 * What the form mode asks (spec §3): the table, which of its columns each key matches (in the keys' order), the columns
 * to bring, an optional condition on the table (`t`), and what to do with several rows for one key: refuse them (the
 * pull fails) or take the highest value of each column.
 */
export type LookupForm = { table: string; match: string[]; columns: string[]; where?: string; pick: "one" | "max" };

/** The column of `:keys` numbering its rows: every answer row carries it back (`k._k`), so it finds its row. */
export const KEY_NO = "_k";

/**
 * The SQL the form writes for `keys` (their `as` names): the keys joined to the table, each column brought under its own
 * name in lower case, with `k._k` so each answer row finds its row. Without columns it only tells which keys have a row
 * (EXISTS), so a key never repeats.
 */
export function lookupFormSql(form: LookupForm, keys: readonly string[]): string {
  const on = keys.map((k, i) => `t.${form.match[i] ?? k} = k.${k}`);
  const where = form.where?.trim() ? [`(${form.where.trim()})`] : [];
  const no = `k.${KEY_NO}`;
  if (!form.columns.length) {
    return [`SELECT ${no}`, `FROM ${KEYS_PLACEHOLDER} k`, `WHERE EXISTS (SELECT 1 FROM ${form.table} t WHERE ${[...on, ...where].join(" AND ")})`].join("\n");
  }
  const cols = form.columns.map((c) => (form.pick === "max" ? `MAX(t.${c}) AS ${c.toLowerCase()}` : `t.${c} AS ${c.toLowerCase()}`));
  return [
    `SELECT ${[no, ...cols].join(", ")}`,
    `FROM ${KEYS_PLACEHOLDER} k`,
    `JOIN ${form.table} t ON ${on.join(" AND ")}`,
    ...(where.length ? [`WHERE ${where[0]}`] : []),
    ...(form.pick === "max" ? [`GROUP BY ${no}`] : []),
  ].join("\n");
}

/** The columns the form brings, as the lookup names them (lower case). */
export const formColumns = (form: LookupForm) => form.columns.map((c) => c.toLowerCase());

/** Whether `l`'s query is still what its form wrote (going back to the form is offered only then). */
export const formStillWrites = (l: Pick<LookupLike, "form" | "query" | "keys">) => !!l.form && l.query === lookupFormSql(l.form, l.keys.map((k) => k.as));

/**
 * A key value as sent (equal values sent once): integer without sign noise or leading zeros, decimal without trailing
 * zeros, a date as yyyy-mm-dd, text as it is. Null = the value isn't of the key's type (the row is quarantined, never sent).
 */
export function lookupKeyValue(type: LookupKeyType, v: string): string | null {
  if (type === "text") return v;
  const t = v.trim();
  if (type === "date") {
    const d = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/.exec(t)?.[1];
    if (!d) return null;
    const ms = Date.parse(`${d}T00:00:00Z`);
    return !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(d) ? d : null;
  }
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(t);
  if (!m) return null;
  const sign = m[1] === "-" ? "-" : "";
  const whole = m[2]!.replace(/^0+(?=\d)/, "");
  const frac = (m[3] ?? "").replace(/0+$/, "");
  if (type === "integer" && frac) return null;
  const out = frac ? `${whole}.${frac}` : whole;
  return out === "0" ? "0" : `${sign}${out}`;
}

// ------------------------------------------------------------------------------------------------ Count all rows
// The row funnel after Test on the sample (owner, 3 Dec): how a database source's rows narrow over all its data, not
// only the sample, counted on the worker.

/** A count reads at most this many rows of the source's query; past it, it stops before reading any. */
export const COUNT_ROWS_MAX = 200_000;
/** A count's result is kept this long, then purged (the person may leave and come back). */
export const COUNT_KEEP_HOURS = 24;
/** Counts a person may start per hour (each runs every lookup over all the rows). */
export const COUNT_STARTS_PER_HOUR = 10;
/** A count stops after this long on the worker (the queue's expiry). */
export const COUNT_MAX_HOURS = 3;
/** The states of a count: waiting for the worker, reading, finished, stopped on a failure. */
export const COUNT_STATUSES = ["queued", "running", "done", "failed"] as const;
export type CountStatus = (typeof COUNT_STATUSES)[number];
