// Sources (recon spec §7): kinds, engines, version states and the limits a client form needs. Zod-free for client code.
import { APP_UTC_OFFSET_SEC } from "@starterkit/ui/lib/format";

export const SOURCE_KINDS = ["db_watermark", "db_snapshot", "file_inbox"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];
export const SOURCE_STATUSES = ["active", "paused"] as const;
export type SourceStatus = (typeof SOURCE_STATUSES)[number];
export const DB_ENGINES = ["postgres", "mysql", "mssql", "oracle"] as const;
export type DbEngine = (typeof DB_ENGINES)[number];
/** Hosts on this machine: TLS starts off for them; turning TLS off for any other host is confirmed and recorded (REC-F2b). */
export const isLocalHost = (host: string) => ["localhost", "127.0.0.1", "host.docker.internal"].includes(host.trim().toLowerCase());
/** The connection field a failed test points at (REC-F2b); null = none of them. */
export const CONNECTION_FIELDS = ["host", "port", "username", "password", "database", "tls"] as const;
export type ConnectionField = (typeof CONNECTION_FIELDS)[number];
/** draft → in_review → published (the one before it retires); a reject sends in_review back to draft. */
export const VERSION_STATUSES = ["draft", "in_review", "published", "retired"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];
/** A file the inbox picked up: ingested, rejected (same content as one already ingested) or failed (nothing written). */
export const SOURCE_FILE_STATUSES = ["ingested", "rejected", "failed"] as const;
export type SourceFileStatus = (typeof SOURCE_FILE_STATUSES)[number];
/** A snapshot per business date: loading → active (the one before it superseded) or failed (the active one stays). */
export const SNAPSHOT_STATUSES = ["loading", "active", "failed", "superseded"] as const;
export type SnapshotStatus = (typeof SNAPSHOT_STATUSES)[number];
/** Source health for the business date in progress (sourceHealth, apps/api/src/modules/ingest/health.ts). */
export const SOURCE_HEALTH = ["healthy", "degraded", "down"] as const;
/**
 * The Sources list's state filter and summary tiles (Figma 02 Sources v1.0.6): healthy; attention = degraded, down or
 * not judged yet; paused; draft = no published version (ingests nothing).
 */
export const SOURCE_STATE_FILTERS = ["healthy", "attention", "paused", "draft"] as const;
export type SourceStateFilter = (typeof SOURCE_STATE_FILTERS)[number];
export type SourceHealthState = (typeof SOURCE_HEALTH)[number];
export const FIELD_TYPES = ["string", "integer", "decimal", "date", "datetime", "boolean"] as const;
/** How a file source's file is read (FileFormat's kinds). */
export const FILE_KINDS = ["delimited", "fixed_width", "excel"] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export const FILE_ENCODINGS = ["utf-8", "latin1", "windows-1252", "utf-16le"] as const;
/** How a source writes its amount: whole currency units (1500.00) or minor units such as cents (150000). */
export const AMOUNT_UNITS = ["major", "minor"] as const;
export type AmountUnit = (typeof AMOUNT_UNITS)[number];

/**
 * ISO 4217 minor-unit exponent of the currencies the product knows (spec §8: amount_minor is in the minor unit of its
 * currency). ponytail: a short built-in table, not the whole ISO list; a currency outside it is quarantined, add it here.
 */
export const CURRENCY_EXPONENT: Readonly<Record<string, number>> = {
  IDR: 2, USD: 2, EUR: 2, SGD: 2, JPY: 0, KWD: 3, BHD: 3, MYR: 2, GBP: 2, AUD: 2, CNY: 2, HKD: 2, SAR: 2,
};
/** ISO 4217 numeric code → alphabetic code, for the currencies of CURRENCY_EXPONENT. */
const CURRENCY_NUMERIC: Readonly<Record<string, string>> = {
  "360": "IDR", "840": "USD", "978": "EUR", "702": "SGD", "392": "JPY", "414": "KWD", "048": "BHD", "458": "MYR",
  "826": "GBP", "036": "AUD", "156": "CNY", "344": "HKD", "682": "SAR",
};
/**
 * The unit a source's amount is read in: the declared `unit`, else (a spec saved before it existed) minor for an
 * integer field or a CEL value, major for a decimal field — what ingest did then, so the stored answers stay the same.
 */
export function amountUnit(spec: {
  fields: readonly { name: string; type: string }[];
  mapping: { amount_minor?: ({ field: string } | { cel: string }) & { unit?: AmountUnit } };
}): AmountUnit | null {
  const a = spec.mapping.amount_minor;
  if (!a) return null;
  if (a.unit) return a.unit;
  return "field" in a && spec.fields.find((f) => f.name === a.field)?.type === "decimal" ? "major" : "minor";
}

const places = (n: number) => `${n} decimal place${n === 1 ? "" : "s"}`;
/**
 * An amount `n` read at `scale` decimal places (25517.79 = 2551779n at 2; an integer at 0) to minor units (spec §8).
 * `minor`: a whole number as it is. `major`: scaled to `exponent`, the ISO 4217 minor unit of the row's currency
 * (`code` names it in the reason); more significant decimals than the currency has is refused, never rounded.
 */
export function toMinor(n: bigint, scale: number, unit: AmountUnit, exponent: number, code: string): { v: bigint } | { why: string } {
  let used = scale;
  for (let r = n; used > 0 && r % 10n === 0n; r /= 10n) used--;
  if (n === 0n) used = 0;
  if (unit === "minor") return used ? { why: `${places(used)}; minor units are whole numbers` } : { v: n / 10n ** BigInt(scale) };
  if (used > exponent) return { why: `${places(used)}; ${code} allows ${exponent}` };
  return { v: exponent >= scale ? n * 10n ** BigInt(exponent - scale) : n / 10n ** BigInt(scale - exponent) };
}

/** A currency as a source writes it (" idr ", "IDR", "360", "48") → its ISO alphabetic code, or null when unknown. */
export function currencyCode(s: string): string | null {
  const t = s.trim().toUpperCase();
  const code = /^\d{1,3}$/.test(t) ? CURRENCY_NUMERIC[t.padStart(3, "0")] : t;
  return code !== undefined && Object.hasOwn(CURRENCY_EXPONENT, code) ? code : null;
}

/**
 * How sources write a debit or a credit (trimmed, any case), English and Indonesian. ponytail: the codes known so far;
 * a row with another is quarantined, add the source's own here.
 */
const DIRECTION_CODES: Readonly<Record<string, "credit" | "debit">> = {
  D: "debit", DR: "debit", DB: "debit", DEBIT: "debit", DEBET: "debit", C: "credit", CR: "credit", K: "credit", CREDIT: "credit", KREDIT: "credit",
};
/** The codes directionOf reads as a debit (upper case): the engine's SQL negates an amount with one (signedAmount's rule). */
export const DEBIT_CODES: readonly string[] = Object.keys(DIRECTION_CODES).filter((c) => DIRECTION_CODES[c] === "debit");
export const DIRECTION_HINT = "D, DR, DB, DEBIT, DEBET or C, CR, K, CREDIT, KREDIT";
/** A direction as a source writes it → "debit" or "credit", or null when it is neither. */
export const directionOf = (s: string): "credit" | "debit" | null => DIRECTION_CODES[s.trim().toUpperCase()] ?? null;

/** A source code: 2–64 of a-z, 0-9, "_" and "-", starting with a letter or digit (sent in any case, stored lower case). */
export const SOURCE_CODE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
export const SOURCE_NAME_MAX = 100;
export const REVIEW_COMMENT_MAX = 1000;
/** A source's daily health deadline, HH:MM in Asia/Jakarta. */
export const HEALTH_DEADLINE = /^([01]\d|2[0-3]):[0-5]\d$/;
/** The calendar every install has (system seed): Saturday and Sunday off, no holidays. */
export const DEFAULT_CALENDAR = "id-default";
/** A source table as `table` or `schema.table`: identifier characters only (also checked against the source's catalog). */
export const DB_TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_$#]{0,127}(\.[A-Za-z_][A-Za-z0-9_$#]{0,127})?$/;
/**
 * Why a date or date-time field's format can't be read, or null. Its parts are yyyy, MM, dd, HH, mm and ss with their
 * case (ingest/coerce.ts patternOf), so a date needs yyyy, MM and dd: the YYYY-MM-DD of Oracle's TO_CHAR reads nothing.
 */
export function dateFormatProblem(format: string): string | null {
  return ["yyyy", "MM", "dd"].every((part) => format.includes(part)) ? null
    : `Date format "${format}" can't be read: write its parts as yyyy, MM and dd (HH, mm and ss for a time), as in yyyy-MM-dd or dd/MM/yyyy HH:mm:ss. Case counts: YYYY and DD are not read.`;
}
/** A stored attribute's name (`attrs.<name>` of a record): a-z, 0-9 and _, starting with a letter, at most 63 characters. */
export const ATTR_NAME = /^[a-z][a-z0-9_]{0,62}$/;

/** At most this many id columns break a tie on the watermark (together they tell rows apart, owner 24 Nov). */
export const WATERMARK_ID_COLUMNS_MAX = 4;
/**
 * A date-only watermark looks back at least a day: a row added later on the same date with a smaller id would else be
 * skipped (rows read again are stored once).
 */
export const DATE_LOOKBACK_MIN_SECONDS = 86_400;
/** An integer watermark (a sequence) looks back this many ids when the spec doesn't say, up to LOOKBACK_IDS_MAX. */
export const LOOKBACK_IDS_DEFAULT = 1000;
export const LOOKBACK_IDS_MAX = 1_000_000;

/** How long a scheduled pull waits to connect, in seconds, when the connection doesn't say; and the longest it may wait. */
export const CONNECT_TIMEOUT_DEFAULT = 15;
export const CONNECT_TIMEOUT_MAX = 120;

/**
 * How often a watermark source is pulled, or a file inbox's folder checked (owner, 21 Nov: "When to read"; 9 Dec: typed
 * like a recon's schedule, any number of minutes up to a day).
 */
export const READ_EVERY_MAX = 1440;
/**
 * When a pulled or folder source is read: every `every_minutes` (1 when left out) from `between.from` through
 * `between.to` (HH:MM, Asia/Jakarta, both ends included to the minute, as a recon's run window; `to` before `from` wraps
 * past midnight; the same time = once a day), or all day from 00:00 when `between` is left out.
 */
export type ReadWhen = { every_minutes?: number; between?: { from: string; to: string } };

const MINUTE_MS = 60_000;
const DAY_MIN = 1440;
const OFFSET_MIN = APP_UTC_OFFSET_SEC / 60;
const minutesOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
/** `w`'s window as minutes of the day: where it starts, how long it lasts (its last minute included) and its step. */
function windowOf(w: ReadWhen | undefined): { from: number; span: number; every: number } {
  const every = Math.max(1, w?.every_minutes ?? 1);
  if (!w?.between) return { from: 0, span: DAY_MIN - 1, every };
  const from = minutesOf(w.between.from);
  return { from, span: (minutesOf(w.between.to) - from + DAY_MIN) % DAY_MIN, every };
}
/** The start of each window (minutes since the epoch, local) that may hold minute `m`, or come right after it. */
const startsAround = (from: number, m: number) => { const day = m - (((m % DAY_MIN) + DAY_MIN) % DAY_MIN); return [day + from - DAY_MIN, day + from, day + from + DAY_MIN]; };

/**
 * The read `w` is due for at `now`: the latest of from, from + every, … at or before `now` within the window holding
 * `now`, or null outside every window. A slot the schedule missed (a worker down) is still due until the next one.
 */
export function readSlotAt(w: ReadWhen | undefined, now: number): number | null {
  const { from, span, every } = windowOf(w);
  const m = Math.floor(now / MINUTE_MS) + OFFSET_MIN;
  const s = startsAround(from, m).filter((x) => m >= x && m <= x + span).pop();
  return s === undefined ? null : (s + Math.floor((m - s) / every) * every - OFFSET_MIN) * MINUTE_MS;
}

/** When `w` reads next after `now` (ms). */
export function nextReadAt(w: ReadWhen | undefined, now: number): number {
  const { from, span, every } = windowOf(w);
  const m = Math.floor(now / MINUTE_MS) + OFFSET_MIN;
  for (const s of startsAround(from, m)) {
    const slot = s + Math.max(0, Math.floor((m - s) / every) + 1) * every;
    if (slot <= s + span) return (slot - OFFSET_MIN) * MINUTE_MS;
  }
  return (startsAround(from, m)[2]! + DAY_MIN - OFFSET_MIN) * MINUTE_MS; // not reached: the third start is after `m`
}

/** Minutes in words: "minute", "15 minutes", "hour", "90 minutes", "2 hours". */
const everyWords = (n: number) => (n === 1 ? "minute" : n === 60 ? "hour" : n % 60 === 0 ? `${n / 60} hours` : `${n} minutes`);
/** `w` in words: "every minute", "every 15 minutes, 06:00–22:00", "once a day at 05:00", "every hour, 22:00–06:00". */
export function readWhenText(w: ReadWhen | undefined): string {
  const often = `every ${everyWords(Math.max(1, w?.every_minutes ?? 1))}`;
  if (!w?.between) return often;
  return w.between.from === w.between.to ? `once a day at ${w.between.from}` : `${often}, ${w.between.from}–${w.between.to}`;
}

/**
 * A spec stored before 9 Dec read between whole hours (`hours: { from, to }`, `to` left out) on a cron aligned to the
 * hour: the same reads as `between` from `from`:00 through its last slot before `to` (migration 0107 rewrote the stored
 * versions; the contract reads any other copy through this).
 */
export function betweenOfHours(h: { from: number; to: number }, every: number): { from: string; to: string } {
  const two = (n: number) => `${String(Math.floor(n / 60) % 24).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  const from = h.from * 60, span = ((h.to - h.from + 24) % 24 || 24) * 60 - 1;
  return { from: two(from), to: two(from + Math.floor(span / every) * every) };
}
