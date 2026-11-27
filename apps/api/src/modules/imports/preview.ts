// Preview (spec §4.2): one MIS date of one query card read through the host connection as a run reads it, nothing
// written. The card's rows, their count and hash (the one a run records when the feed has one card), the first
// PREVIEW_ROWS mapped through the card's mapping with their problems, and the rows the code rules keep out. Within the
// interactive deadline; 60 a minute per user; one log line.
import type { ImportFeedSpec, ImportPreviewDto } from "@starterkit/shared/contracts/imports";
import { PREVIEW_COUNT_CAP, PREVIEW_ROWS } from "@starterkit/shared/imports";
import { ApiError, tooManyAttempts } from "../../kernel/errors";
import { log } from "../../kernel/log";
import { type Ctx, RateLimiter, retryText } from "../auth";
import { ConnectorError, within } from "../ingest";
import { connectorOf, hostCredential } from "./connections";
import { contentHash } from "./hash";
import { compileAll, mapRow } from "./mapping";
import { validateRow } from "./rules";
import { readDate } from "./source";

/** The preview's deadline, under the web's 10 s wait. */
const PREVIEW_SECONDS = 9;
const previews = new RateLimiter("import-preview", 60, 60_000);

/** `queryId`: the card to read; the first one when left out. */
export async function preview(ctx: Ctx, spec: ImportFeedSpec, date: string, queryId?: string): Promise<ImportPreviewDto> {
  const wait = await previews.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  if (!spec.queries?.length || !spec.readinessQuery) throw new ApiError("bad_request", "Write the query and the readiness query to preview a date.");
  const card = queryId === undefined ? spec.queries[0]! : spec.queries.find((q) => q.id === queryId);
  if (!card) throw new ApiError("bad_request", `The feed has no query ${queryId}. Save the query first, or preview another one.`);
  const cred = await hostCredential();
  let result = "error";
  try {
    const dated = await within(connectorOf(cred.options, cred.password), PREVIEW_SECONDS, (c) => readDate(c, spec.readinessQuery!, [card], date, PREVIEW_COUNT_CAP));
    if (!dated.ready) {
      result = "not_ready";
      return { ready: false, columns: [], rows: [], total: 0, capped: false, hash: null, mapped: [], unmapped: [] };
    }
    result = "ok";
    const read = dated.cards[0]!;
    const compiled = card.mapping?.length ? compileAll(card.mapping) : null;
    if (compiled && "error" in compiled) throw new ApiError("bad_request", `Mapping: ${compiled.column}: ${compiled.error}.`);
    const unmapped = new Map<string, number>();
    const mapped: ImportPreviewDto["mapped"] = [];
    read.rows.forEach((raw, i) => {
      if (!compiled) return;
      const m = mapRow(raw, spec.codeRules, compiled);
      if ("unmapped" in m) unmapped.set(m.unmapped, (unmapped.get(m.unmapped) ?? 0) + 1);
      if (i >= PREVIEW_ROWS) return;
      if ("values" in m) mapped.push({ values: m.values, errors: spec.table ? validateRow(m.values, spec.table) : [] });
      else mapped.push({ values: null, errors: ["unmapped" in m ? m.unmapped : m.error] });
    });
    return {
      ready: true, columns: read.columns, rows: read.rows.slice(0, PREVIEW_ROWS), total: read.rows.length, capped: read.capped,
      hash: read.capped ? null : contentHash(read.columns, read.rows), mapped, unmapped: [...unmapped].map(([reason, rows]) => ({ reason, rows })),
    };
  } catch (e) {
    if (e instanceof ConnectorError) {
      result = e.kind;
      throw new ApiError("bad_request", e.message);
    }
    throw e;
  } finally {
    log.info({ userId: ctx.user.id, date, queryId: card.id, result }, "import preview");
  }
}
