// What a feed's spec must hold to be saved (spec §4–§6). Only the parts that are there are checked: a feed may be saved
// incomplete while its scheduler is off. A problem is a 400 that names its part.
import type { ImportDbFeedSpec, ImportFeedSpec, ImportFileFeedSpec, ImportMapping } from "@starterkit/shared/contracts/imports";
import { ruleKinds, ruleProblem } from "@starterkit/shared/import-row-rules";
import { codeRulesFromQuery, SYSTEM_COLUMNS } from "@starterkit/shared/imports";
import { SOURCE_MEMBER } from "@starterkit/shared/import-files";
import { ApiError } from "../../kernel/errors";
import { checkSelect, ConnectorError } from "../ingest";
import { compileAll } from "./mapping";
import { usesDate } from "./source";

const bad = (message: string) => new ApiError("bad_request", message);

function select(label: string, q: string): void {
  try {
    checkSelect("mssql", q);
  } catch (e) {
    if (e instanceof ConnectorError) throw bad(`${label}: ${e.message}`);
    throw e;
  }
  if (!usesDate(q)) throw bad(`${label}: filter on one MIS date with :julian_mis_date (or :mis_date).`);
}

/** One card's mapping against the table (`label` names the card); a file feed's may read `file.*`, a host feed's not. */
function mapping(label: string, m: ImportMapping, t: ImportFeedSpec["table"], kind: ImportFeedSpec["kind"]): void {
  if (!t) throw bad(`${label}: define the target table first.`);
  const names = t.columns.map((c) => c.name);
  const stray = m.find((x) => !names.includes(x.column));
  if (stray) throw bad(`${label}: ${stray.column} isn't a column of the table.`);
  const twice = m.find((x, i) => m.findIndex((y) => y.column === x.column) !== i);
  if (twice) throw bad(`${label}: ${twice.column} is mapped twice.`);
  const unmapped = t.columns.find((c) => c.required && !m.some((x) => x.column === c.name && x.expr.trim() !== ""));
  if (unmapped) throw bad(`${label}: ${unmapped.name} is required, so it needs an expression.`);
  const compiled = compileAll(m, kind);
  if ("error" in compiled) throw bad(`${label}: ${compiled.column}: ${compiled.error}.`);
}

/**
 * The query cards (owner 27 Nov): each a checked SELECT on one MIS date; ids and names (any case) unique; a code (a
 * TLBTCD list of a query) read by one card only, or its rows would load twice. A feed of one card says "Query" as
 * before cards existed; several name the card.
 */
function cards(qs: NonNullable<ImportDbFeedSpec["queries"]>): void {
  const ids = qs.map((q) => q.id);
  const dupId = ids.find((id, i) => ids.indexOf(id) !== i);
  if (dupId) throw bad(`Queries: two queries have the id ${dupId}.`);
  const names = qs.map((q) => q.name.trim().toLowerCase());
  const dupName = qs.find((_, i) => names.indexOf(names[i]!) !== i);
  if (dupName) throw bad(`Queries: two queries are named ${dupName.name.trim()}. Give each its own name.`);
  for (const q of qs) select(qs.length === 1 ? "Query" : q.name, q.query);
  const readBy = new Map<string, string[]>();
  for (const q of qs) for (const r of codeRulesFromQuery(q.query, "")?.rules ?? []) readBy.set(r.code, [...(readBy.get(r.code) ?? []), q.name]);
  const twice = [...readBy].filter(([, by]) => by.length > 1);
  if (twice.length) {
    const what = twice.map(([code, by]) => `TLBTCD ${code} (${by.join(", ")})`).join("; ");
    throw bad(`Queries: ${twice.length === 1 ? "a code is" : "codes are"} read by more than one query, so ${twice.length === 1 ? "its" : "their"} rows would load twice: ${what}. Keep each code in one query.`);
  }
}

/** A table definition: each column once, no system column, sizes that make sense, a dedupe key of its columns. */
/** `memberKey`: the dedupe key may name source_member (a zip package feed taking every matching member, spec 2026-12-01 §6). */
function tableChecks(t: ImportFeedSpec["table"], memberKey = false): void {
  if (t) {
    const names = t.columns.map((c) => c.name);
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) throw bad(`Table: the column ${dup} is listed twice.`);
    const sys = names.find((n) => (SYSTEM_COLUMNS as readonly string[]).includes(n));
    if (sys) throw bad(`Table: ${sys} is added to every table on its own; leave it out.`);
    if (names.includes(SOURCE_MEMBER)) throw bad(`Table: ${SOURCE_MEMBER} is added on its own to a table a zip package's members load; use another name.`);
    for (const c of t.columns) {
      if (c.type === "numeric" && c.scale !== undefined && c.precision !== undefined && c.scale > c.precision) throw bad(`Table: ${c.name} has more decimals than digits.`);
      if (c.type === "char" && c.length === undefined) throw bad(`Table: ${c.name} is char: give its length.`);
    }
    if (!memberKey && t.dedupe.some((d) => d.column === SOURCE_MEMBER)) throw bad(`Table: only a feed reading every matching member of a zip may have ${SOURCE_MEMBER} in its dedupe key.`);
    const missing = t.dedupe.find((d) => !names.includes(d.column) && !(memberKey && d.column === SOURCE_MEMBER));
    if (missing) throw bad(`Table: the dedupe key's column ${missing.column} isn't a column of the table.`);
  }
}

export function checkSpec(spec: ImportFeedSpec): void {
  if (spec.kind === "file") {
    // a file feed (spec 2026-12-01): one mapping over the file's columns into its table
    tableChecks(spec.table, memberKeyAllowed(spec));
    if (spec.mapping) mapping("Mapping", spec.mapping, spec.table, "file");
    rowRules(spec);
    if (spec.schedule && new Set(spec.schedule.crons.map((c) => c.trim())).size !== spec.schedule.crons.length) throw bad("Schedule: a cron is listed twice.");
    return;
  }
  const qs = spec.queries ?? [];
  cards(qs);
  if (spec.readinessQuery !== undefined) select("Readiness query", spec.readinessQuery);
  const t = spec.table;
  tableChecks(t);
  // each card's mapping fills the one table, checked against it as a feed's one mapping was
  for (const q of qs) if (q.mapping) mapping(qs.length === 1 ? "Mapping" : `Mapping of ${q.name}`, q.mapping, t, "db_host");
  if (spec.codeRules) {
    const codes = spec.codeRules.rules.map((r) => r.code);
    const dup = codes.find((c, i) => codes.indexOf(c) !== i);
    if (dup) throw bad(`Code rules: ${dup} is listed twice.`);
    // every card's rows go through the code rules, so every card selects their column
    const col = new RegExp(`\\b${spec.codeRules.column}\\b`, "i");
    const blind = qs.find((q) => !col.test(q.query));
    if (blind) throw bad(`Code rules: ${qs.length === 1 ? "the query doesn't" : `${blind.name} doesn't`} select ${spec.codeRules.column}.`);
  }
  if (spec.schedule && new Set(spec.schedule.crons.map((c) => c.trim())).size !== spec.schedule.crons.length) throw bad("Schedule: a cron is listed twice.");
}

/** A file feed's rows to load (import-row-rules.ts): each rule on a column of its table, its condition fit for the column's type. */
function rowRules(spec: ImportFileFeedSpec): void {
  const rules = [...(spec.keepOnly ?? []), ...(spec.leaveOut ?? [])];
  if (!rules.length) return;
  if (!spec.table) throw bad("Rows to load: define the target table first.");
  const kinds = ruleKinds(spec.table.columns);
  for (const r of rules) {
    if (!(r.column in kinds)) throw bad(`Rows to load: ${r.column} isn't a column of the table.`);
    const p = ruleProblem(r, kinds[r.column]!);
    if (p) throw bad(`Rows to load: ${p}`);
  }
}

/** Whether a feed's dedupe key may name source_member: a zip package feed taking every matching member (spec 2026-12-01 §6). */
export const memberKeyAllowed = (spec: ImportFeedSpec): boolean => spec.kind === "file" && spec.location?.package?.take === "all";
