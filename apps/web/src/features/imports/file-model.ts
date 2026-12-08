// An Import file feed (spec 2026-12-01, stage 1) on screen, pure: its server as a form (FTP or SFTP, a password or a
// private key, the SFTP host key confirmed), where its file is (a path whose date tokens are its File date, the readiness
// wait) and how it is read (the file reader's format and the columns' names), each with its checks in the API's words,
// and the spec those parts make. One implementation for the New feed wizard and the feed's tabs.
import type { ImportReportCheckDto } from "@starterkit/shared/contracts/import-report";
import type {
  ImportFileConnectionBody, ImportFileConnectionDto, ImportFileConnectionTyped, ImportFileFeedSpec, ImportFileLocation, ImportFileRead,
} from "@starterkit/shared/contracts/imports";
import type { FileFormat } from "@starterkit/shared/contracts/sources";
import {
  FILE_COLUMN_NAME, FILE_DEFAULT_PORT, FILE_READY_SECONDS, FILE_READY_SECONDS_MAX, type FileEngine, HOST_KEY_FINGERPRINT, locationProblem, memberPatternProblem, resolveLocation, resolveMember,
  ZIP_PASSWORD_MAX, type ZipTake,
} from "@starterkit/shared/import-files";
import { canonicalJson } from "@starterkit/shared/imports";
import { OP_VALUES, opsFor, type RowRule, type RowRuleOp, type RuleColumnKind, ruleProblem } from "@starterkit/shared/import-row-rules";
import { appDayStart, formatDate, formatNumber } from "@starterkit/ui/lib/format";

// ---- The server

export type ConnectionDraft = {
  engine: FileEngine; host: string; port: string; user: string; tls: boolean; auth: "password" | "key";
  password: string; privateKey: string; passphrase: string; timeout: string;
  /** The SFTP host key the user confirmed (pinned on save); null = none yet. */
  hostKey: string | null;
  /** A zip package's password as typed (spec 2026-12-01 §6): stored encrypted with the secret; empty = keep the saved one. */
  zipPassword: string;
};

/** A saved server as a form (its secret never comes back: empty = keep the stored one), or a new one. */
export function connectionDraftOf(c?: ImportFileConnectionDto | null): ConnectionDraft {
  return {
    engine: c?.engine ?? "sftp", host: c?.host ?? "", port: String(c?.port ?? FILE_DEFAULT_PORT[c?.engine ?? "sftp"]), user: c?.user ?? "", tls: c?.tls ?? false,
    auth: c?.auth ?? "password", password: "", privateKey: "", passphrase: "", timeout: String(c?.connectTimeoutSeconds ?? 15), hostKey: c?.hostKey ?? null, zipPassword: "",
  };
}

/** The other engine's port when the port was still this one's default. */
export function withEngine(d: ConnectionDraft, engine: FileEngine): ConnectionDraft {
  const port = d.port === String(FILE_DEFAULT_PORT[d.engine]) || !d.port.trim() ? String(FILE_DEFAULT_PORT[engine]) : d.port;
  return { ...d, engine, port, tls: engine === "sftp" ? false : d.tls, auth: engine === "ftp" ? "password" : d.auth, hostKey: engine === "ftp" ? null : d.hostKey };
}

export type ConnectionErrors = Partial<Record<"host" | "port" | "user" | "password" | "privateKey" | "timeout" | "hostKey", string>>;

/**
 * What keeps the server from saving (`stored`: a secret is saved for this sign-in, so it may be left empty), or from a
 * test (`test`: a host key need not be confirmed yet).
 */
export function connectionProblems(d: ConnectionDraft, o: { stored: boolean; test?: boolean }): ConnectionErrors {
  const e: ConnectionErrors = {};
  if (!d.host.trim()) e.host = "Enter the server's name or address.";
  else if (d.host.trim().length > 255) e.host = "Keep the server's name under 256 characters.";
  const port = Number(d.port);
  if (!/^\d{1,5}$/.test(d.port.trim()) || port < 1 || port > 65535) e.port = "Use a port from 1 to 65535.";
  if (!d.user.trim()) e.user = "Enter the user the server knows.";
  if (d.auth === "password" && !d.password && !o.stored) e.password = "Enter the password.";
  if (d.auth === "key" && !d.privateKey.trim() && !o.stored) e.privateKey = "Paste the private key.";
  if (d.auth === "key" && d.privateKey.trim() && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(d.privateKey)) e.privateKey = "Paste the whole private key, from its BEGIN line to its END line.";
  const t = Number(d.timeout);
  if (!/^\d{1,3}$/.test(d.timeout.trim()) || t < 1 || t > 120) e.timeout = "Use whole seconds, 1 to 120.";
  if (!o.test && d.engine === "sftp" && !d.hostKey) e.hostKey = "Test the connection and confirm the server's host key.";
  return e;
}

/** The secret as typed (only what this sign-in uses), or nothing when left empty. */
const secretOf = (d: ConnectionDraft) => (d.auth === "password"
  ? (d.password ? { password: d.password } : {})
  : (d.privateKey.trim() ? { privateKey: d.privateKey.trim(), ...(d.passphrase ? { passphrase: d.passphrase } : {}) } : {}));
const fieldsOf = (d: ConnectionDraft) => ({
  engine: d.engine, host: d.host.trim(), port: Number(d.port), user: d.user.trim(), tls: d.engine === "ftp" && d.tls, auth: d.engine === "ftp" ? "password" as const : d.auth,
  connectTimeoutSeconds: Number(d.timeout),
});

const zipOf = (d: ConnectionDraft) => (d.zipPassword ? { zipPassword: d.zipPassword } : {});
/** PUT …/connection's body: the secret and the zip password only when typed (else the stored ones stay). */
export const connectionBody = (d: ConnectionDraft): ImportFileConnectionBody => ({ ...fieldsOf(d), ...secretOf(d), hostKey: d.engine === "sftp" ? d.hostKey : null, ...zipOf(d) });

/** A test's or a preview's `connection`: the key expected is the confirmed one, else none (any key is shown). */
export const typedConnection = (d: ConnectionDraft): ImportFileConnectionTyped => ({ ...fieldsOf(d), ...secretOf(d), hostKey: d.engine === "sftp" ? d.hostKey : null, ...zipOf(d) });

/**
 * The body of a connection test: the server as typed and, when a location is known, only the parts a test looks at
 * (its path only; the API refuses any other key, such as a saved location's `readySeconds`).
 */
export const testBody = (d: ConnectionDraft, location: Pick<ImportFileLocation, "path" | "package"> | null | undefined, date: string) =>
  ({ connection: typedConnection(d), ...(location ? { location: lookAt(location), date } : {}) });

/** The part of a location a test or a detect looks at: its path and package (their routes refuse any other key, such as `readySeconds`). */
export const lookAt = (l: Pick<ImportFileLocation, "path" | "package">) => ({ path: l.path, ...(l.package ? { package: l.package } : {}) });

/** What changed from the saved server, besides the secret (whose emptiness means "keep"). */
export const connectionDirty = (d: ConnectionDraft, saved: ImportFileConnectionDto | null): boolean => {
  const base = connectionDraftOf(saved);
  return !saved || (["engine", "host", "port", "user", "tls", "auth", "timeout", "hostKey"] as const).some((k) => d[k] !== base[k]) || !!d.password || !!d.privateKey.trim() || !!d.zipPassword;
};

/** A host key fingerprint as OpenSSH prints it (SHA256:…). */
export const isFingerprint = (s: string) => HOST_KEY_FINGERPRINT.test(s);

// ---- Where the file is

/** Where a date's file is; `zip`: it is a zip package, whose members `member` picks (one, or every matching one), maybe password-protected. */
export type LocationDraft = { path: string; ready: string; zip: boolean; member: string; take: ZipTake; encrypted: boolean };
export const LOCATION_DEFAULT: LocationDraft = { path: "", ready: String(FILE_READY_SECONDS), zip: false, member: "", take: "one", encrypted: false };
export const locationDraftOf = (l?: ImportFileLocation): LocationDraft =>
  (l ? { path: l.path, ready: String(l.readySeconds), zip: !!l.package, member: l.package?.member ?? "", take: l.package?.take ?? "one", encrypted: l.package?.encrypted ?? false } : LOCATION_DEFAULT);
const int = (s: string) => (/^-?\d{1,4}$/.test(s.trim()) ? Number(s) : NaN);

export type LocationErrors = Partial<Record<"path" | "ready" | "member" | "zipPassword", string>>;
export function locationProblems(d: LocationDraft): LocationErrors {
  const e: LocationErrors = {};
  const p = locationProblem(d.path);
  if (p) e.path = p;
  if (d.zip) {
    const m = memberPatternProblem(d.member);
    if (m) e.member = m;
  }
  const r = int(d.ready);
  if (Number.isNaN(r) || r < 0 || r > FILE_READY_SECONDS_MAX) e.ready = `Use whole seconds, 0 to ${FILE_READY_SECONDS_MAX}.`;
  return e;
}
export const locationOf = (d: LocationDraft): ImportFileLocation => ({
  path: d.path.trim(), readySeconds: int(d.ready), ...(d.zip ? { package: { kind: "zip" as const, member: d.member.trim(), take: d.take, encrypted: d.encrypted } } : {}),
});

/**
 * Why a password-protected zip can't be read as set: none typed and none stored (`stored`: the feed's server has one), or
 * one too long; else null.
 */
export function zipPasswordProblem(d: Pick<LocationDraft, "zip" | "encrypted">, typed: string, stored: boolean): string | null {
  if (!d.zip || !d.encrypted) return null;
  if (typed.length > ZIP_PASSWORD_MAX) return `Keep the zip's password under ${ZIP_PASSWORD_MAX} characters.`;
  return !typed && !stored ? "Enter the zip's password, or say it has none." : null;
}

/** The member names a File date resolves to, as the form's example says it; null while the pattern is wrong. */
export function memberExample(d: Pick<LocationDraft, "member">, fileDate: string): string | null {
  if (memberPatternProblem(d.member)) return null;
  return `File date ${formatDate(appDayStart(fileDate))} ${fileDate.slice(0, 4)} → ${resolveMember(d.member, fileDate)}`;
}

/** The path a File date resolves to, as the form's example says it ("File date 29 Nov 2026 → /20261129/X_20261129.TXT"); null while the path is wrong. */
export function locationExample(d: Pick<LocationDraft, "path">, fileDate: string): string | null {
  if (locationProblem(d.path)) return null;
  return `File date ${formatDate(appDayStart(fileDate))} ${fileDate.slice(0, 4)} → ${resolveLocation(d.path, fileDate).path}`;
}

/** When a File date is due, in words: "the next day", "3 days later". */
export const dueDayText = (days: number): string => (days === 0 ? "the same day" : days === 1 ? "the next day" : `${days} days later`);

// ---- How it is read

/**
 * The columns whose name the error summary names (empty, shared with another column, or holding a quote, a backslash or
 * a control character), by index. Every column sharing a name is marked, the one being typed in included.
 */
export function invalidNames(columns: readonly string[]): Set<number> {
  return new Set(columns.flatMap((c, i) => (!c.trim() || !FILE_COLUMN_NAME.test(c) || columns.indexOf(c) !== i || columns.lastIndexOf(c) !== i ? [i] : [])));
}

/** A report's checks on a preview that found nothing wrong, in one sentence. */
export function reportCheckText(r: ImportReportCheckDto, capped: boolean): string {
  const part = capped ? " (the preview reads the file's first 16 MB)" : "";
  const totals = r.totals ? `Totals check: ${r.totals.message}` : "Totals check off: the feed has no total line to compare.";
  return `${totals} It reads like its format: ${formatNumber(r.lines)} lines${part}, ${formatNumber(r.unclassified)} fitting no layout.`;
}

/** How a reading reads, in one line (the wizard's review). */
export function readSummary(r: ImportFileRead | null): string {
  if (r?.format.kind === "report") {
    const f = r.format;
    return `Print report: ${f.kinds.find((k) => k.id === f.load)?.title ?? ""}, ${r.columns.length} columns; totals check ${f.totals ? `on ("${f.totals.match}")` : "off"}`;
  }
  return `${r?.format.kind === "fixed_width" ? "Fixed width" : "Delimited"}, ${r?.columns.length ?? 0} columns`;
}

/** What the every-day threshold is for a report (its number, or the default it takes), in one sentence. */
export function unclassifiedNote(f: { unclassified: number | null; totals: unknown }): string {
  if (f.unclassified !== null) return `Up to ${f.unclassified.toLocaleString("en-US")} lines may fit no layout; one more fails the date. Empty: the default.`;
  return f.totals
    ? "Empty: one in a thousand of the file's non-blank lines, at most 50. One more fails the date."
    : "Empty: none, since the file has no totals check to catch a row read wrong. Set a number to allow some.";
}

/** Whether a feed's file is checked against its own totals, said on the feed's File tab (spec 2026-12-01 §8). */
export function totalsState(r: ImportFileRead | null | undefined): string {
  if (!r || r.format.kind !== "report") return "Off: a delimited or fixed-width file prints no total line to compare.";
  const t = r.format.totals;
  if (!t) return `Off: no total line is confirmed for this report, so its rows load without a totals check. ${r.format.unclassified === null ? "Every line must then fit a layout." : `Up to ${r.format.unclassified.toLocaleString("en-US")} lines may fit no layout.`}`;
  return `On: each date's file is compared with its total line "${t.match}" (${t.scope === "section" ? "each section" : "the whole file"}: ${t.figures.map((f) => f.name).join(", ")}) before anything loads.`;
}

/** A new feed's reading before a sample is read: delimited, no header. */
export const READ_DEFAULT: { format: Extract<FileFormat, { kind: "delimited" }>; columns: string[] } = { format: { kind: "delimited", delimiter: ";", quote: null, header: false, encoding: "utf-8" }, columns: [] };

/** Detection's columns as names a mapping can read: each once, trimmed, `col_NN` for an empty one. */
export function columnsFromDetect(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map((n, i) => {
    let name = n.trim().replace(/["\\]/g, "") || `col_${String(i + 1).padStart(2, "0")}`;
    if (!FILE_COLUMN_NAME.test(name)) name = `col_${String(i + 1).padStart(2, "0")}`;
    while (seen.has(name)) name = `${name}_${i + 1}`;
    seen.add(name);
    return name;
  });
}

/**
 * The columns' names once the format changed: a fixed-length column keeps the name of the one that started at the same
 * character (a split keeps the left part's, a merge the first's), a new one gets the reader's col_NN, free; a fixed-length
 * format set from another kind takes the names in order; any other change keeps them.
 */
export function namesAfter(prev: FileFormat, names: readonly string[], next: FileFormat): string[] {
  if (next.kind !== "fixed_width") return [...names];
  const byStart = prev.kind === "fixed_width" ? new Map(prev.columns.map((c, i) => [c.start, names[i]])) : null;
  const kept = next.columns.map((c, i) => (byStart ? byStart.get(c.start) : names[i]));
  const taken = new Set(kept.filter((n): n is string => n !== undefined));
  return kept.map((n, i) => {
    if (n !== undefined) return n;
    const base = `col_${String(i + 1).padStart(2, "0")}`;
    let name = base;
    for (let k = 2; taken.has(name); k++) name = `${base}_${k}`;
    taken.add(name);
    return name;
  });
}

/**
 * Whether another sample (a date, a zip member) keeps the reading as it stands, with its names: detection reads it alike
 * (a fixed-length format's column starts aside, which are set by hand) and, for a delimited file, into as many columns.
 * Else the sample's own proposal replaces it.
 */
export function keepsReading(cur: ImportFileRead | null, detected: FileFormat, columns: number): boolean {
  if (!cur || cur.format.kind === "report" || cur.format.kind !== detected.kind) return false;
  if (detected.kind === "fixed_width" && cur.format.kind === "fixed_width") {
    const { columns: _a, ...a } = cur.format;
    const { columns: _b, ...b } = detected;
    return canonicalJson(a) === canonicalJson(b);
  }
  return canonicalJson(cur.format) === canonicalJson(detected) && cur.columns.length === columns;
}

/** How many columns a format gives a row (null: as many as the sample's rows have). */
export const formatColumns = (f: FileFormat): number | null => (f.kind === "fixed_width" ? f.columns.length : null);

export type ReadErrors = Partial<Record<"format" | "columns", string>>;
export function readProblems(r: ImportFileRead | null): ReadErrors {
  if (!r) return { format: "Read a sample of the file first: its columns are what the table is mapped from." };
  const e: ReadErrors = {};
  if (r.format.kind === "report") {
    if (!r.columns.length) e.columns = "Read a sample of the report first: its columns are what the table is mapped from.";
    else if (new Set(r.columns).size !== r.columns.length) e.columns = "Give each column and context value its own name.";
    else if (r.columns.some((c) => !FILE_COLUMN_NAME.test(c))) e.columns = "A column's name can't hold a quote, a backslash or a control character.";
    const t = r.format.totals;
    if (t?.figures.some((f) => f.measure === "sum" && !f.column)) e.format = "Pick the column each totals figure adds up.";
    if (t?.figures.some((f) => f.where && !f.where.values.length)) e.format = "Name the codes each totals figure's filter keeps, or count every row.";
    if ([...r.format.columns, ...r.format.context].some((c) => c.type === "date" && !c.date)) e.format = "Confirm how each date column is written.";
    return e;
  }
  if ((r.format.kind as string) === "excel") e.format = "A file feed reads delimited or fixed-width text files.";
  if (!r.columns.length) e.columns = "Read a sample of the file first: its columns are what the table is mapped from.";
  else if (new Set(r.columns).size !== r.columns.length) e.columns = "Give each column its own name.";
  else if (r.columns.some((c) => !FILE_COLUMN_NAME.test(c))) e.columns = "A column's name can't hold a quote, a backslash or a control character.";
  else if (formatColumns(r.format) !== null && formatColumns(r.format) !== r.columns.length) e.columns = "Name as many columns as the format cuts each line into.";
  return e;
}

/** A file feed's spec with these parts (the rest kept); a part left null stays out. */
export function fileSpecWith(spec: ImportFileFeedSpec, parts: { location?: ImportFileLocation | null; read?: ImportFileRead | null }): ImportFileFeedSpec {
  const { location: l, read: r, ...rest } = spec;
  const location = parts.location === undefined ? l : parts.location ?? undefined;
  const read = parts.read === undefined ? r : parts.read ?? undefined;
  return { ...rest, ...(location ? { location } : {}), ...(read ? { read } : {}) };
}

// ---- Rows to load (owner, 8 Dec: import-row-rules.ts)

/** One rule as the screen edits it: its values as typed (a list: separated by commas, semicolons or new lines; `to`: between's last value). */
export type RuleDraft = { column: string; when: RowRuleOp; text: string; to: string };
/** A table column the rules may name, with how its values compare. */
export type RuleColumn = { name: string; kind: RuleColumnKind };
export const splitValues = (text: string): string[] => text.split(/[,;\n]+/).map((v) => v.trim()).filter(Boolean);
export function ruleDraftOf(r: RowRule): RuleDraft {
  const v = r.values ?? [];
  return OP_VALUES[r.when] === "two" ? { column: r.column, when: r.when, text: v[0] ?? "", to: v[1] ?? "" } : { column: r.column, when: r.when, text: v.join(", "), to: "" };
}
export function ruleOfDraft(d: RuleDraft): RowRule {
  const shape = OP_VALUES[d.when];
  if (shape === "none") return { column: d.column, when: d.when };
  const values = shape === "list" ? splitValues(d.text) : shape === "one" ? [d.text.trim()].filter(Boolean) : [d.text.trim(), d.to.trim()].filter(Boolean);
  return { column: d.column, when: d.when, values };
}
/** The rules as the spec saves them: a list without rules saves as no key. */
export const rowRulesOf = (keep: readonly RuleDraft[], out: readonly RuleDraft[]): Pick<ImportFileFeedSpec, "keepOnly" | "leaveOut"> =>
  ({ ...(keep.length ? { keepOnly: keep.map(ruleOfDraft) } : {}), ...(out.length ? { leaveOut: out.map(ruleOfDraft) } : {}) });
/** What the spec holds of the rules, in the shape rowRulesOf saves. */
export const savedRowRules = (spec: Pick<ImportFileFeedSpec, "keepOnly" | "leaveOut">): Pick<ImportFileFeedSpec, "keepOnly" | "leaveOut"> =>
  rowRulesOf((spec.keepOnly ?? []).map(ruleDraftOf), (spec.leaveOut ?? []).map(ruleDraftOf));
/** Why a rule can't be saved against the table's columns as edited (one taken out of the table; a condition or value that doesn't fit), or null. */
export function ruleDraftProblem(d: RuleDraft, columns: readonly RuleColumn[]): string | null {
  const c = columns.find((x) => x.name === d.column);
  if (!c) return `${d.column} isn't a column of the table any more: choose another column or remove the rule.`;
  return ruleProblem(ruleOfDraft(d), c.kind);
}
/** A new rule on `column`: "is one of" for text, "is at least" for a number or a date. */
export const newRuleDraft = (c: RuleColumn): RuleDraft => ({ column: c.name, when: c.kind === "text" ? "in" : "gte", text: "", to: "" });
/** The rule on another column: its condition kept when the column offers it, else that column's first; its values kept. */
export function withRuleColumn(d: RuleDraft, c: RuleColumn): RuleDraft {
  return { ...d, column: c.name, when: opsFor(c.kind).includes(d.when) ? d.when : newRuleDraft(c).when };
}
