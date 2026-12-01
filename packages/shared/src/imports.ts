// The Import section (DEC-066, docs/superpowers/specs/2026-11-27-import-host-design.md): the names, limits and states a
// form or a screen needs as values, zod-free for client code.

/** A target staging table: `stg_<biller>_host`, lower case words joined by `_`, at most 63 characters (PostgreSQL). */
export const STG_TABLE_NAME = /^(?=.{1,63}$)stg_[a-z0-9]+(_[a-z0-9]+)*_host$/;
/** A target column: a lower case identifier, at most 63 characters. */
export const COLUMN_NAME = /^[a-z][a-z0-9_]{0,62}$/;
/** A query card's id: q1, q2 … (stable: its mapping and its test keep it when cards are renamed or reordered). */
export const QUERY_CARD_ID = /^q[1-9]\d{0,2}$/;
export const QUERY_CARD_NAME_MAX = 60;
/** Query cards a feed may have. */
export const QUERY_CARDS_MAX = 10;
/** `import_file_history.source` of a feed, as import-host writes it (`KAI_TLHIST`); never changes once used. */
export const HISTORY_SOURCE = /^[A-Z][A-Z0-9_]{1,62}$/;
/** The batch prefix of `import_file_history.file_name` (`<prefix>:<YYYY-MM-DD>`, import-host: `HISTORY_TLHIST`). */
export const BATCH_PREFIX = /^[A-Z][A-Z0-9_]{1,62}$/;
/** A run or due time, HH:MM in Asia/Jakarta. */
export const RUN_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Column types a target table may have. */
export const COLUMN_TYPES = ["varchar", "char", "numeric", "integer", "bigint", "date", "time", "timestamptz"] as const;
export type ColumnType = (typeof COLUMN_TYPES)[number];
/**
 * Columns every target table gets on its own; a feed doesn't list them. `deleted_at` (spec 2026-11-30 §8): a row the
 * source no longer has when its date is read again is marked deleted, never removed; a table made before it gets it
 * through "Prepare for revisions" (POST …/table/revisions).
 */
export const SYSTEM_COLUMNS = ["file_history_id", "uuid", "created_at", "updated_at", "deleted_at"] as const;

/** Rows a preview shows. */
export const PREVIEW_ROWS = 50;
/** Rows a preview reads at most (it counts and hashes them all below this). */
export const PREVIEW_COUNT_CAP = 100_000;
/** Dates the monitor shows, the newest last. */
export const MONITOR_DAYS = 14;
/** A scheduled run that hasn't started this many minutes after its time is missed. */
export const START_GRACE_MINUTES = 10;
/** A running run whose heartbeat is older than this is stuck. */
export const HEARTBEAT_STALE_SECONDS = 120;
/** A PROCESSING history row older than this is a lock left behind (import-host's PROCESSING_TIMEOUT_MINUTES). */
export const LOCK_STALE_MINUTES = 60;
/**
 * How a skipped check's message starts when a file feed's file changed on the server after its date was loaded on an
 * earlier day (import-biller's rule leaves it as loaded): Monitoring's "file_changed" item, until the date is run.
 */
export const FILE_CHANGED = "The file changed on the server after it was loaded:";
/** How a failed check's message starts when the source database couldn't be reached (Monitoring: Connection failing). */
export const CONNECTION_FAILED = "Connection failed:";

/** A feed's MIS date in the monitor. */
export const DATE_STATES = ["waiting", "not_ready", "imported", "late", "missing", "failed", "rerun"] as const;
export type DateState = (typeof DATE_STATES)[number];
/** A feed's scheduler in the monitor. */
export const SCHEDULER_STATES = ["ok", "missed", "stuck", "lock_left", "connection_failing", "last_run_failed", "off"] as const;
export type SchedulerState = (typeof SCHEDULER_STATES)[number];
/** Scheduler states that are an issue (Needs attention and the badge); `ok` and `off` aren't. */
export const BAD_SCHEDULER_STATES: readonly SchedulerState[] = ["missed", "stuck", "lock_left", "connection_failing", "last_run_failed"];
/** Date states from the worst to the best: a recon's state for a MIS date is its worst feed's, and lists sort by it. */
export const DATE_STATES_WORST_FIRST: readonly DateState[] = ["missing", "failed", "not_ready", "waiting", "rerun", "late", "imported"];
/** A date that arrived (loaded, on time or late): a recon is ready for a MIS date when every feed's date arrived. */
export const ARRIVED_STATES: readonly DateState[] = ["imported", "late"];

// ---- Monitoring by exception (DEC-067, docs/superpowers/specs/2026-11-30-recon-categories-and-monitoring-design.md §6)

/** MIS dates a feed's punctuality is judged over (median arrival, share on time), the newest being yesterday. */
export const PUNCTUALITY_DAYS = 30;
/**
 * What a Needs attention item is about, worst first (the list's order): the worker down, dates past due and not loaded,
 * failed dates, a stuck run, a lock left, a scheduler failing to connect, a failed last run, a missed run time, a file
 * feed's file changed on the server after its date was loaded, the newest date arriving late, a database refusing
 * connections often.
 */
export const ATTENTION_KINDS = ["worker_down", "missing", "failed", "stuck", "lock_left", "connection_failing", "last_run_failed", "missed", "file_changed", "late", "refusals"] as const;
export type AttentionKind = (typeof ATTENTION_KINDS)[number];
/**
 * What an item offers: `run` (Run now for its dates: POST …/run from the oldest to the newest), `retry` (each failed date:
 * POST …/retry), `release` (its stuck run by `runId`, or its lock by its date: POST …/release), `open` (the feed's page,
 * or Monitoring's Connections panel for an item without a feed).
 */
export const ATTENTION_ACTIONS = ["run", "retry", "release", "open"] as const;
export type AttentionAction = (typeof ATTENTION_ACTIONS)[number];
/** MIS dates one run takes at most (POST …/run). */
export const RUN_DATES_MAX = 62;
/**
 * What a run does with one MIS date, from its history (POST …/run answers each date's): `load` = nothing loaded yet
 * (missing, not ready, waiting); `retry` = its FAILED batch is released, then the date is read again (a revision when an
 * older version is imported); `revise` = IMPORTED or set to RERUN: read again and compared on the dedupe key, only the
 * changed rows updated, new ones added, the ones the source no longer has marked deleted (spec 2026-11-30 §8); `held` =
 * a batch of it is still loading (the run skips it while that batch is live, and takes it over once it is stale);
 * `signed_off` = a recon reading the feed's table signed off a business date its rows carry: it can't run (POST …/run
 * refuses it) until a rerun request reopens that date in the recon.
 */
export const RUN_PLANS = ["load", "retry", "revise", "held", "signed_off"] as const;
export type RunPlan = (typeof RUN_PLANS)[number];
/** Why a MIS date can't run: a recon signed off a business date of its rows (the calendar, the Run dialog, POST …/run). */
export const SIGNED_OFF_REASON = "Signed off in a recon: final.";
/** Dedupe key collisions a refused key change or a failed date names at most. */
export const KEY_CLASHES_MAX = 10;
/**
 * What an import connects to: the staging database (stg_* tables, history), the DWH (the host connection) and the file
 * feeds' FTP / SFTP servers (together: each feed has its own).
 */
export const DB_TARGETS = ["staging", "dwh", "file"] as const;
export type DbTarget = (typeof DB_TARGETS)[number];
/**
 * A database refuses connections often when, over the last hour, at least this share of its connection attempts were
 * refused and it had at least REFUSAL_ALERT_MIN_ATTEMPTS attempts (a single refusal of a quiet hour isn't a trend).
 */
export const REFUSAL_ALERT_SHARE = 0.2;
export const REFUSAL_ALERT_MIN_ATTEMPTS = 5;
/** What one check of a date found. */
export const CHECK_RESULTS = ["not_ready", "imported", "skipped", "failed", "dry_run"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];
export const RUN_STATUSES = ["running", "done", "failed", "crashed"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
/** `import_file_history.status` (import-host's statuses; RERUN is set by hand or by Rerun). */
export const HISTORY_STATUSES = ["PROCESSING", "IMPORTED", "FAILED", "SUPERSEDED", "RERUN"] as const;
export type HistoryStatus = (typeof HISTORY_STATUSES)[number];

/** `HISTORY_TLHIST.JULIAN_MIS_DATE` of a `YYYY-MM-DD` date: year × 1000 + day of the year (2026-11-03 → 2026307). */
export function julianDate(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return y * 1000 + Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86_400_000) + 1;
}

/**
 * import-host's host-biller mapping (feeds/host_biller.py `map_row`, verified on KAI 4624, INDOVISION 4618, GARUDA 4620)
 * as CEL over `row` (the query's columns as text), `code` (the row's code rule: `source_type`, `transaction_type`) and
 * `out` (the columns mapped before). "" = NULL. Numeric DWH values arrive as digits (numeric(x,0) cast to text).
 */
export const HOST_BILLER_MAPPING: readonly { column: string; expr: string }[] = [
  { column: "transaction_code", expr: "row.TLBTCD" },
  { column: "date", expr: 'parse_date(pad_left(row.TLBTDT, "0", 6), "ddMMyy")' },
  { column: "card_number", expr: "row.TLBF15" },
  { column: "amount", expr: "scale(row.TLBF04, -2)" },
  { column: "sender_account_number", expr: 'row.TLBF01 == "" ? "" : pad_left(row.TLBF01, "0", 15)' },
  { column: "ref_id", expr: "trimmed(row.TLBDS1)" },
  { column: "branch", expr: "row.TLSVBR" },
  { column: "ref_number", expr: 'row.TLBF16 == "" ? "" : pad_left(row.TLBF16, "0", 12)' },
  { column: "terminal_id", expr: "row.TLBID" },
  // token 3 of TLBTPN, not TLBTMI (off by seconds in 16 of 34 KAI rows)
  { column: "time", expr: 'parse_time(word_at(row.TLBTPN, 3), "HHmmss")' },
  { column: "remark", expr: "trimmed(row.TLBTPN)" },
  { column: "channel_id", expr: 'trimmed(strip_prefix(trimmed(row.TLBDS2), "CHANNEL ID"))' },
  // a reversal is two rows (one with TLBCOR = 'Y'), both TLBDEL = 'M'
  { column: "status", expr: 'trimmed(row.TLBDEL) == "M" ? "Reversal" : (trimmed(row.TLTXOK) == "Y" && (row.TERR01 == "" || row.TERR01 == "0") ? "Success" : "Failed")' },
  { column: "transaction_type", expr: 'code.transaction_type != "" ? code.transaction_type : trimmed(row.RMAPID)' },
  { column: "rc", expr: "row.TERR01" },
  { column: "drcr", expr: "trimmed(row.TLBDC1)" },
  { column: "jurnal_seq", expr: 'row.TLBJSN == "" ? "" : first_chars(pad_left(row.TLBTDT, "0", 6), 4) + pad_left(row.TLBJSN, "0", 5)' },
  { column: "business_date", expr: 'out.date == "" ? "" : add_days(out.date, 1)' },
  { column: "fee", expr: "" },
  { column: "merchant_id", expr: "" },
  { column: "source_type", expr: "code.source_type" },
];

type TemplateColumn = { name: string; type: ColumnType; required: boolean; precision?: number; scale?: number; length?: number; allowed?: string[] };
const v = (name: string, required = true): TemplateColumn => ({ name, type: "varchar", required });
/** import-host's stg_kai_host layout (sql/create_stg_kai_host.sql), shared by every host-biller table; Garuda adds tlbf05/07/10. */
export const HOST_BILLER_COLUMNS: readonly TemplateColumn[] = [
  v("transaction_code"), { name: "date", type: "date", required: true }, v("card_number"), { name: "amount", type: "numeric", precision: 18, scale: 2, required: true },
  v("sender_account_number"), v("ref_id"), v("branch"), v("ref_number"), v("terminal_id"), { name: "time", type: "time", required: true }, v("remark", false),
  v("channel_id"), v("status"), v("transaction_type"), v("rc"), { name: "drcr", type: "char", length: 1, required: true, allowed: ["D", "C"] }, v("jurnal_seq"),
  { name: "business_date", type: "date", required: true }, { name: "fee", type: "numeric", precision: 18, scale: 2, required: false }, v("merchant_id", false),
  { name: "source_type", type: "varchar", required: true, allowed: ["HOST", "DWH"] },
];
/** The dedupe key of every host-biller table, also its unique index ux_<table>_dedupe: date, upper(btrim(ref_id)), amount, ref_number. */
export const HOST_BILLER_DEDUPE: readonly { column: string; normalize: boolean }[] = [
  { column: "date", normalize: false }, { column: "ref_id", normalize: true }, { column: "amount", normalize: false }, { column: "ref_number", normalize: false },
];

/** import-host's HISTORY_TLHIST columns a host-biller feed reads (feeds/host_biller.py DWH_COLUMNS), in its order: the hash input. */
export const HOST_BILLER_DWH_COLUMNS = [
  "JULIAN_MIS_DATE", "MIS_DATE", "TLBTCD", "TLBTDT", "TLBJSN", "TLBID", "TLSVBR", "TLBF01", "TLBF04", "TLBF15", "TLBF16",
  "TLBTPN", "TLBDS1", "TLBDS2", "TERR01", "TLTXOK", "TLBDEL", "TLBCOR", "TLBDC1", "RMAPID",
] as const;

export type HostBillerInput = {
  /** stg_<biller>_host */
  table: string;
  /** HOST codes (TLBTCD) of the biller, e.g. 4624, 4625; DWH codes shared by billers, told apart by RMAPID. */
  hostCodes: number[];
  dwhCodes: number[];
  /** RMAPID of the biller's rows among the DWH codes, e.g. PAY TICKET KAI. */
  provider: string;
  /** transaction_type of the HOST codes (the old files' biller label), e.g. KAI. */
  label: string;
  /** Codes whose mapping was checked on real rows; the others fail their date until checked. */
  verified: number[];
  /** Raw TLHIST columns kept as-is in columns of their own (Garuda: TLBF05, TLBF07, TLBF10 → tlbf05, tlbf07, tlbf10). */
  extra?: string[];
};

/**
 * A host-biller feed's query, readiness query, table, mapping, code rules and schedule (feeds/host_biller.py
 * `make_feed`), for SQL Server's HISTORY_TLHIST. The history source, batch prefix, start date and due stay the feed's.
 */
export function hostBillerParts(i: HostBillerInput) {
  const extra = i.extra ?? [];
  const ints = (xs: number[]) => xs.map((x) => String(Math.trunc(x))).join(", ");
  const lit = (s: string) => `'${s.replaceAll("'", "''")}'`;
  const cols = [...HOST_BILLER_DWH_COLUMNS, ...extra.filter((e) => !(HOST_BILLER_DWH_COLUMNS as readonly string[]).includes(e))];
  const query = `SELECT ${cols.join(", ")}\nFROM [dbo].[HISTORY_TLHIST]\nWHERE JULIAN_MIS_DATE = :julian_mis_date\n  AND (TLBTCD IN (${ints(i.hostCodes)}) OR (TLBTCD IN (${ints(i.dwhCodes)}) AND RMAPID = ${lit(i.provider)}))`;
  const mapping = [...HOST_BILLER_MAPPING.map((m) => ({ ...m })), ...extra.map((e) => ({ column: e.toLowerCase(), expr: `row.${e}` }))];
  return {
    // one card: every code of a host biller reads alike (import-host's one query per feed)
    queries: [{ id: "q1", name: "Query 1", query, mapping }],
    readinessQuery: "SELECT TOP (1) 1 AS loaded FROM [dbo].[HISTORY_TLHIST] WHERE JULIAN_MIS_DATE = :julian_mis_date",
    table: {
      name: i.table,
      columns: [...HOST_BILLER_COLUMNS.map((c) => ({ ...c })), ...extra.map((e) => ({ name: e.toLowerCase(), type: "numeric" as const, required: false }))],
      dedupe: HOST_BILLER_DEDUPE.map((d) => ({ ...d })),
    },
    codeRules: {
      column: "TLBTCD",
      rules: [
        ...i.hostCodes.map((c) => ({ code: String(c), sourceType: "HOST", transactionType: i.label, verified: i.verified.includes(c) })),
        ...i.dwhCodes.map((c) => ({ code: String(c), sourceType: "DWH", transactionType: "", verified: i.verified.includes(c) })),
      ],
    },
    schedule: { crons: ["30 6,8 * * *"], maxMinutes: 30 },
    revision: "none" as const,
  };
}

/** The default history source of a feed named `name`: its first word in upper case + _TLHIST ("KAI host" → KAI_TLHIST). */
export function defaultHistorySource(name: string): string {
  const w = (name.trim().split(/\s+/)[0] ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]/.test(w) ? `${w}_TLHIST` : "";
}

/** The label a history source stands for (KAI_TLHIST → KAI): the HOST rows' transaction type. */
export const labelOf = (historySource: string): string => historySource.replace(/_TLHIST$/, "");

type CodeRule = { code: string; sourceType: string; transactionType: string; verified: boolean };

/**
 * Code rules read from a host query (plan B, owner 27 Nov): every code in a `TLBTCD IN (…)` list; a list followed by
 * `AND RMAPID` holds DWH codes (their transaction type is the row's RMAPID), the others HOST codes (transaction type
 * `label`). Rules already there keep their verified flag and their types; a new code starts unverified, so a date with
 * it fails until its mapping is checked (import-host's gate). Null when the query has no TLBTCD list.
 */
export function codeRulesFromQuery(query: string, label: string, current: readonly CodeRule[] = []): { column: string; rules: CodeRule[] } | null {
  // the column bare, quoted ("TLBTCD") or bracketed ([TLBTCD]), as SQL Server and the stand-ins spell it
  const lists = [...query.matchAll(/\bTLBTCD["\]]?\s+IN\s*\(([\d\s,]+)\)(\s+AND\s+["[]?RMAPID\b)?/gi)];
  if (!lists.length) return null;
  const seen = new Map<string, CodeRule>();
  for (const m of lists) {
    const dwh = !!m[2];
    for (const code of m[1]!.split(",").map((c) => c.trim()).filter(Boolean)) {
      if (seen.has(code)) continue;
      const had = current.find((r) => r.code === code);
      seen.set(code, had ?? { code, sourceType: dwh ? "DWH" : "HOST", transactionType: dwh ? "" : label, verified: false });
    }
  }
  return { column: "TLBTCD", rules: [...seen.values()] };
}

/**
 * JSON with every object's keys sorted. PostgreSQL's jsonb keeps keys in its own order, so a spec read back from the
 * database compares equal to the same spec as sent only through this (an array keeps its order: it means something).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v);
}

/** The next free card id after `ids` (q1, q2 …). */
export function nextQueryCardId(ids: readonly string[]): string {
  const used = ids.map((id) => Number(id.slice(1))).filter(Number.isFinite);
  return `q${(used.length ? Math.max(...used) : 0) + 1}`;
}

/**
 * The code rules of every card together: each card's TLBTCD lists, a rule kept as it was for a code still listed.
 * `overlap`: codes two cards both read (their rows would load twice; a save is refused).
 */
export function codeRulesFromQueries(queries: readonly { query: string }[], label: string, current: readonly CodeRule[] = []): { codeRules: { column: string; rules: CodeRule[] } | null; overlap: string[] } {
  const rules = new Map<string, CodeRule>();
  const overlap = new Set<string>();
  for (const q of queries) {
    const mine = codeRulesFromQuery(q.query, label, current);
    for (const r of mine?.rules ?? []) {
      if (rules.has(r.code)) overlap.add(r.code);
      else rules.set(r.code, r);
    }
  }
  return { codeRules: rules.size ? { column: "TLBTCD", rules: [...rules.values()] } : null, overlap: [...overlap] };
}
