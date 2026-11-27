// What a feed's spec must hold to be saved (spec §4–§6). Only the parts that are there are checked: a feed may be saved
// incomplete while its scheduler is off. A problem is a 400 that names its part.
import type { ImportFeedSpec } from "@starterkit/shared/contracts/imports";
import { SYSTEM_COLUMNS } from "@starterkit/shared/imports";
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

export function checkSpec(spec: ImportFeedSpec): void {
  if (spec.query !== undefined) select("Query", spec.query);
  if (spec.readinessQuery !== undefined) select("Readiness query", spec.readinessQuery);
  const t = spec.table;
  if (t) {
    const names = t.columns.map((c) => c.name);
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) throw bad(`Table: the column ${dup} is listed twice.`);
    const sys = names.find((n) => (SYSTEM_COLUMNS as readonly string[]).includes(n));
    if (sys) throw bad(`Table: ${sys} is added to every table on its own; leave it out.`);
    for (const c of t.columns) {
      if (c.type === "numeric" && c.scale !== undefined && c.precision !== undefined && c.scale > c.precision) throw bad(`Table: ${c.name} has more decimals than digits.`);
      if (c.type === "char" && c.length === undefined) throw bad(`Table: ${c.name} is char: give its length.`);
    }
    const missing = t.dedupe.find((d) => !names.includes(d.column));
    if (missing) throw bad(`Table: the dedupe key's column ${missing.column} isn't a column of the table.`);
  }
  if (spec.mapping) {
    if (!t) throw bad("Mapping: define the target table first.");
    const names = t.columns.map((c) => c.name);
    const stray = spec.mapping.find((m) => !names.includes(m.column));
    if (stray) throw bad(`Mapping: ${stray.column} isn't a column of the table.`);
    const twice = spec.mapping.find((m, i) => spec.mapping!.findIndex((x) => x.column === m.column) !== i);
    if (twice) throw bad(`Mapping: ${twice.column} is mapped twice.`);
    const unmapped = t.columns.find((c) => c.required && !spec.mapping!.some((m) => m.column === c.name && m.expr.trim() !== ""));
    if (unmapped) throw bad(`Mapping: ${unmapped.name} is required, so it needs an expression.`);
    const compiled = compileAll(spec.mapping);
    if ("error" in compiled) throw bad(`Mapping: ${compiled.column}: ${compiled.error}.`);
  }
  if (spec.codeRules) {
    const codes = spec.codeRules.rules.map((r) => r.code);
    const dup = codes.find((c, i) => codes.indexOf(c) !== i);
    if (dup) throw bad(`Code rules: ${dup} is listed twice.`);
    if (spec.query !== undefined && !new RegExp(`\\b${spec.codeRules.column}\\b`, "i").test(spec.query)) {
      throw bad(`Code rules: the query doesn't select ${spec.codeRules.column}.`);
    }
  }
  if (spec.schedule && new Set(spec.schedule.crons.map((c) => c.trim())).size !== spec.schedule.crons.length) throw bad("Schedule: a cron is listed twice.");
}
