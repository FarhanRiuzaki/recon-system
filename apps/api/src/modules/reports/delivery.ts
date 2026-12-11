// A report's delivery (DEC-072 stage 3, owner 11 Dec 2026): the space's FTP / SFTP connections, a report's mode
// (Manual, or Automatic: a file of each date made and sent when the date is signed off, never after a run and never
// by the clock), and the sends. A send that meets a passing failure (the server didn't answer, refused or dropped the
// connection) is tried again after REPORT_SEND_RETRY_MINUTES, then given up; a lasting one (sign-in refused, a changed
// host key, a missing folder) fails at once. Every failure keeps one fixed sentence, never the server's text. Send
// again makes a new send of the same stored file, for a Final file only. A connection's secret is encrypted with
// DATA_ENCRYPTION_KEY and never answered nor logged; an SFTP server's host key is pinned as on an Import file feed.
import { stat } from "node:fs/promises";
import type { Page } from "@starterkit/shared/contracts/common";
import type {
  ReportDeliveryBody, ReportDestinationBody, ReportDestinationDto, ReportDestinationListQuery, ReportDestinationTestBody, ReportDestinationTestDto, ReportSendDto, ReportSendListQuery, SendReportFileBody,
} from "@starterkit/shared/contracts/reports";
import { FILE_ENGINE_LABEL } from "@starterkit/shared/import-files";
import { parseStoredSpec } from "@starterkit/shared/report-spec";
import { REPORT_SEND_RETRY_MINUTES, remotePathOf } from "@starterkit/shared/reports";
import { and, count, eq, gt, inArray, isNull, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { loadWorkerConfig } from "../../kernel/config";
import { decryptSecret, encryptSecret } from "../../kernel/crypto";
import type { InTx, Tx } from "../../kernel/db";
import { ApiError, isUniqueViolation, notFound, tooManyAttempts } from "../../kernel/errors";
import { enqueue, QUEUES } from "../../kernel/jobs";
import { log } from "../../kernel/log";
import { likeEscape, one, pageQuery, sortSql } from "../../kernel/pagination";
import { recordActivity } from "../audit";
import { type Ctx, RateLimiter, retryText } from "../auth";
import { FileServerError, type FileServerErrorKind, type ServerOptions, type ServerSecret, ServerStop, withServer } from "../imports";
import { spaces, withSpace } from "../spaces";
import { users } from "../users";
import { fileOnDisk, insertFile, reportsDirOf } from "./make";
import { reportDestinations, reportFiles, reports, reportSends, reportTemplates, reportVersions } from "./schema";
import { inSpace } from "./service";

type DestinationRow = typeof reportDestinations.$inferSelect;
type SendRow = typeof reportSends.$inferSelect;
type Options = Omit<ReportDestinationBody, "name" | "password" | "privateKey" | "passphrase">;
const OPTION_KEYS = ["engine", "host", "port", "user", "tls", "auth", "connectTimeoutSeconds", "hostKey"] as const;
const optionsOf = (b: Pick<ReportDestinationTestBody, (typeof OPTION_KEYS)[number]>): Options =>
  Object.fromEntries(OPTION_KEYS.map((k) => [k, k === "hostKey" ? (b.hostKey ?? null) : b[k]])) as Options;
const serverOf = (o: Options, hostKey: string | null = o.hostKey): ServerOptions =>
  ({ engine: o.engine, host: o.host, port: o.port, user: o.user, tls: o.tls, connectTimeoutSeconds: o.connectTimeoutSeconds, hostKey });
const secretOf = (r: DestinationRow): ServerSecret => JSON.parse(decryptSecret(r.secretEnc)) as ServerSecret;
const typedSecret = (b: Pick<ReportDestinationTestBody, "auth" | "password" | "privateKey" | "passphrase">): ServerSecret | null =>
  (b.auth === "password" ? (b.password ? { password: b.password } : null) : b.privateKey ? { privateKey: b.privateKey, ...(b.passphrase ? { passphrase: b.passphrase } : {}) } : null);
const fits = (s: ServerSecret, auth: "password" | "key") => (auth === "password" ? !!s.password : !!s.privateKey);
/** The stored secret goes only to the server and user it was saved for. */
const sameServer = (a: Options, b: Options) => a.engine === b.engine && a.host === b.host && a.port === b.port && a.user === b.user;
const typeAgain = (auth: "password" | "key") => new ApiError("bad_request", auth === "password"
  ? "Type the password again: the saved one goes only to the server and user it was saved for."
  : "Paste the private key again: the saved one goes only to the server and user it was saved for.");
const target = (d: { id: string; name: string }) => ({ type: "report_destination", id: d.id, label: d.name });
const NOW = sql`now()`;

// ---- The space's connections

async function ownDestination(tx: InTx, spaceId: string, id: string, lock = false): Promise<DestinationRow> {
  const q = tx.select().from(reportDestinations).where(and(eq(reportDestinations.spaceId, spaceId), eq(reportDestinations.id, id)));
  const [d] = await (lock ? q.for("update") : q);
  if (!d) throw notFound("connection");
  return d;
}

async function destinationDtos(tx: InTx, spaceId: string, rows: DestinationRow[]): Promise<ReportDestinationDto[]> {
  if (!rows.length) return [];
  const used = await tx.select({ d: reports.destinationId, n: count() }).from(reports)
    .where(and(eq(reports.spaceId, spaceId), inArray(reports.destinationId, rows.map((r) => r.id)))).groupBy(reports.destinationId);
  return rows.map((r) => {
    const o = r.options as Options;
    return { id: r.id, name: r.name, ...o, hostKey: o.hostKey ?? null, reports: used.find((u) => u.d === r.id)?.n ?? 0, updatedAt: r.updatedAt.toISOString() };
  });
}

const DESTINATION_SORT = { name: reportDestinations.name, updatedAt: reportDestinations.updatedAt };

/** GET …/reports/destinations: the space's connections by name. */
export function listDestinations(ctx: Ctx, q: ReportDestinationListQuery): Promise<Page<ReportDestinationDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const like = q.q?.trim() ? `%${likeEscape(q.q.trim())}%` : null;
    const where = and(eq(reportDestinations.spaceId, spaceId), like ? sql`${reportDestinations.name} ilike ${like}` : undefined);
    const page = await pageQuery({
      rows: tx.select().from(reportDestinations).where(where).$dynamic(), count: tx.select(one).from(reportDestinations).where(where).$dynamic(),
      orderBy: sortSql(q.sort, DESTINATION_SORT, "name", reportDestinations.id), query: q, map: (r) => r, on: tx,
    });
    return { ...page, items: await destinationDtos(tx, spaceId, page.items) };
  });
}

const nameTaken = () => new ApiError("duplicate", "A connection of this space has that name already.");

/** POST …/reports/destinations: a new connection; its secret is needed. */
export function createDestination(ctx: Ctx, b: ReportDestinationBody): Promise<ReportDestinationDto> {
  const secret = typedSecret(b);
  if (!secret) throw new ApiError("bad_request", b.auth === "password" ? "Enter the password." : "Paste the private key.");
  return inSpace(ctx, async (tx, spaceId) => {
    const o = optionsOf(b);
    const [row] = await tx.insert(reportDestinations).values({ id: Bun.randomUUIDv7(), spaceId, name: b.name, engine: o.engine, options: o, secretEnc: encryptSecret(JSON.stringify(secret)), updatedBy: ctx.user.id })
      .returning() as [DestinationRow];
    await recordActivity(tx, ctx, { action: "report.destination.create", target: target(row), after: { name: row.name, ...o } });
    return (await destinationDtos(tx, spaceId, [row]))[0]!;
  }).catch((e) => { throw isUniqueViolation(e) ? nameTaken() : e; });
}

/**
 * PATCH …/reports/destinations/:id: its name and settings. A secret left out keeps the stored one, but only for the
 * same server and user and the same sign-in kind. One entry with what changed (`password: true` / `privateKey: true`
 * when replaced); nothing changed writes nothing.
 */
export function updateDestination(ctx: Ctx, id: string, b: ReportDestinationBody): Promise<ReportDestinationDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const cur = await ownDestination(tx, spaceId, id, true);
    const before = cur.options as Options, next = optionsOf(b);
    const typed = typedSecret(b);
    if (!typed && !fits(secretOf(cur), b.auth)) throw new ApiError("bad_request", b.auth === "password" ? "Enter the password: none is saved for this connection." : "Paste the private key: none is saved for this connection.");
    if (!typed && !sameServer(before, next)) throw typeAgain(b.auth);
    const changed = OPTION_KEYS.filter((k) => before[k] !== next[k]);
    if (!changed.length && !typed && cur.name === b.name) return (await destinationDtos(tx, spaceId, [cur]))[0]!;
    const [row] = await tx.update(reportDestinations).set({ name: b.name, engine: next.engine, options: next, ...(typed ? { secretEnc: encryptSecret(JSON.stringify(typed)) } : {}), updatedAt: NOW, updatedBy: ctx.user.id })
      .where(eq(reportDestinations.id, cur.id)).returning() as [DestinationRow];
    const pick = (o: Options) => Object.fromEntries(changed.map((k) => [k, o[k]]));
    await recordActivity(tx, ctx, {
      action: "report.destination.update", target: target(row),
      before: { ...(cur.name !== b.name ? { name: cur.name } : {}), ...pick(before) },
      after: { ...(cur.name !== b.name ? { name: b.name } : {}), ...pick(next), ...(typed?.password ? { password: true } : {}), ...(typed?.privateKey ? { privateKey: true } : {}) },
    });
    return (await destinationDtos(tx, spaceId, [row]))[0]!;
  }).catch((e) => { throw isUniqueViolation(e) ? nameTaken() : e; });
}

/** DELETE …/reports/destinations/:id: while no report sends to it. The sends made to it keep its name. */
export function deleteDestination(ctx: Ctx, id: string): Promise<{ ok: true }> {
  return inSpace(ctx, async (tx, spaceId) => {
    const d = await ownDestination(tx, spaceId, id, true);
    const [used] = await tx.select(one).from(reports).where(and(eq(reports.spaceId, spaceId), eq(reports.destinationId, d.id))).limit(1);
    if (used) throw new ApiError("invalid_state", "A report sends to this connection. Give that report another connection, or set it to Manual, first.");
    await tx.delete(reportDestinations).where(eq(reportDestinations.id, d.id));
    const o = d.options as Options;
    await recordActivity(tx, ctx, { action: "report.destination.delete", target: target(d), before: { name: d.name, engine: o.engine, host: o.host, port: o.port, user: o.user } });
    return { ok: true as const };
  });
}

/** What a failure says on a report's screens: the client's fixed sentence, but for the two that name a feed there. */
const SAID: Partial<Record<FileServerErrorKind, string>> = {
  host_key: "The server's host key isn't the one confirmed for this connection: it may have been replaced, or someone may be in between. Test the connection and confirm the new key only if the change is expected.",
  not_found: "The folder isn't on the server, or the user may not write there.",
};
const said = (e: FileServerError) => SAID[e.kind] ?? e.message;

/** A test's deadline in all, under the web's 10 s wait for an answer. */
const TEST_SECONDS = 9;
const tests = new RateLimiter("report-destination-test", 20, 60_000);

/** `run` within `seconds`; when it gives up, its connections are closed and no retry starts. */
async function deadline<T>(seconds: number, run: (stop: ServerStop) => Promise<T>): Promise<T> {
  const stop = new ServerStop();
  let timer: Timer | undefined;
  try {
    return await Promise.race([run(stop), new Promise<never>((_, fail) => { timer = setTimeout(() => { stop.stop(); fail(new FileServerError("timeout", "deadline")); }, seconds * 1000); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST …/reports/destinations/test: connects as typed (the saved secret of `id` when none is typed, for the same
 * server and user only; an SFTP key checked against the one expected) and lists the folder. 20 a minute per user; one
 * log line without the user name, password or key. A failure answers ok false with one fixed sentence.
 */
export async function testDestination(ctx: Ctx, b: ReportDestinationTestBody): Promise<ReportDestinationTestDto> {
  const wait = await tests.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  const o = optionsOf(b);
  let secret = typedSecret(b);
  let expected = b.hostKey ?? null;
  if (b.id) {
    const cur = await inSpace(ctx, (tx, spaceId) => ownDestination(tx, spaceId, b.id!));
    const before = cur.options as Options;
    if (!secret) {
      if (!sameServer(before, o) || !fits(secretOf(cur), b.auth)) throw typeAgain(b.auth);
      secret = secretOf(cur);
    }
    // the pinned key stays the one expected while the server is the same and none is typed
    if (b.hostKey === undefined && sameServer(before, o)) expected = before.hostKey ?? null;
  }
  if (!secret) throw new ApiError("bad_request", b.auth === "password" ? "Enter the password." : "Paste the private key.");
  let result = "error";
  try {
    const hostKey = await deadline(TEST_SECONDS, (stop) => withServer(serverOf(o, expected), secret, async (srv) => { await srv.list(b.folder || "."); return srv.hostKey; }, stop));
    result = "ok";
    const what = o.engine === "sftp" && !expected ? " Check the host key below and confirm it."
      : o.engine === "ftp" && !o.tls ? " Plain FTP: the password and the files cross the network unencrypted. Turn on explicit TLS if the server offers it." : "";
    return { ok: true, message: `Connected to the ${FILE_ENGINE_LABEL[o.engine]} server${b.folder ? " and found the folder" : ""}.${what}`, code: null, hostKey, hostKeyChanged: false };
  } catch (e) {
    if (!(e instanceof FileServerError)) throw e;
    result = e.kind;
    return { ok: false, message: said(e), code: e.code, hostKey: (e as { shown?: string }).shown ?? null, hostKeyChanged: e.kind === "host_key" };
  } finally {
    log.info({ userId: ctx.user.id, spaceId: ctx.space!.id, engine: o.engine, host: o.host, port: o.port, result }, "report destination test");
  }
}

// ---- A report's delivery

/** PUT …/reports/items/:id/delivery: Manual, or Automatic to a connection of the space and a folder on it. */
export function setDelivery(ctx: Ctx, id: string, b: ReportDeliveryBody): Promise<{ ok: true }> {
  return inSpace(ctx, async (tx, spaceId) => {
    const [r] = await tx.select().from(reports).where(and(eq(reports.spaceId, spaceId), eq(reports.id, id))).for("update");
    if (!r) throw notFound("report");
    const name = async (d: string | null) => (d ? (await tx.select({ name: reportDestinations.name }).from(reportDestinations).where(and(eq(reportDestinations.spaceId, spaceId), eq(reportDestinations.id, d))))[0]?.name ?? null : null);
    const to = b.destinationId ? await name(b.destinationId) : null;
    if (b.destinationId && to === null) throw notFound("connection");
    if (r.mode === b.mode && r.destinationId === b.destinationId && r.folder === b.folder) return { ok: true as const };
    await tx.update(reports).set({ mode: b.mode, destinationId: b.destinationId, folder: b.folder, updatedAt: NOW }).where(eq(reports.id, r.id));
    await recordActivity(tx, ctx, {
      action: "report.delivery", target: { type: "report", id: r.id, label: r.name },
      before: { mode: r.mode, connection: await name(r.destinationId), folder: r.folder }, after: { mode: b.mode, connection: to, folder: b.folder },
    });
    return { ok: true as const };
  });
}

/** A new send of `f` to `d`, queued in the caller's transaction (it starts when that commits). */
async function queueSend(tx: InTx, f: typeof reportFiles.$inferSelect, d: DestinationRow, folder: string, askedBy: string | null): Promise<SendRow> {
  const [row] = await tx.insert(reportSends).values({
    id: Bun.randomUUIDv7(), spaceId: f.spaceId, reportId: f.reportId!, fileId: f.id, destinationId: d.id, destinationName: d.name, path: remotePathOf(folder, f.fileName), status: "queued", askedBy,
  }).returning() as [SendRow];
  await enqueue(QUEUES.reportsSend, { spaceId: f.spaceId, sendId: row.id }, { key: row.id, tx });
  return row;
}

/**
 * The sign-off's hook (engine, in its transaction): every Automatic report of the recon whose design is active gets a
 * file of the signed date, made by the worker and sent once ready (`sendIfAuto`). One file per report and date,
 * whatever calls twice.
 */
export async function queueAtSignOff(tx: InTx, spaceId: string, configId: string, date: string): Promise<number> {
  const due = await tx.select({ r: reports, t: reportTemplates, v: reportVersions }).from(reports)
    .innerJoin(reportTemplates, and(eq(reportTemplates.spaceId, reports.spaceId), eq(reportTemplates.id, reports.templateId)))
    .innerJoin(reportVersions, and(eq(reportVersions.spaceId, reports.spaceId), eq(reportVersions.templateId, reports.templateId), eq(reportVersions.status, "active")))
    .where(and(eq(reports.spaceId, spaceId), eq(reports.mode, "automatic"), eq(reportTemplates.configId, configId), isNull(reportTemplates.retiredAt)));
  let n = 0;
  for (const { r, t, v } of due) {
    const [had] = await tx.select(one).from(reportFiles).where(and(eq(reportFiles.spaceId, spaceId), eq(reportFiles.reportId, r.id), eq(reportFiles.fromDate, date), eq(reportFiles.auto, true))).limit(1);
    if (had) continue;
    await insertFile(tx, { spaceId, reportId: r.id, templateId: t.id, versionId: v.id, configId, spec: parseStoredSpec(v.spec), from: date, to: date, askedBy: null, auto: true });
    await tx.update(reports).set({ updatedAt: NOW }).where(eq(reports.id, r.id));
    n++;
  }
  return n;
}

/**
 * After the worker made a file: an automatic one that is ready and was never sent by the app goes to its report's
 * connection, as the report is set now. Safe to call again (the make job's retry, the janitor).
 */
export async function sendIfAuto(on: Tx, spaceId: string, fileId: string): Promise<void> {
  await withSpace({ spaceIds: [spaceId], userId: null }, async (tx) => {
    const [f] = await tx.select().from(reportFiles).where(and(eq(reportFiles.spaceId, spaceId), eq(reportFiles.id, fileId))).for("update");
    if (!f || !f.auto || f.status !== "ready" || !f.reportId) return;
    const [sent] = await tx.select(one).from(reportSends).where(and(eq(reportSends.spaceId, spaceId), eq(reportSends.fileId, f.id), isNull(reportSends.askedBy))).limit(1);
    if (sent) return;
    const [r] = await tx.select().from(reports).where(and(eq(reports.spaceId, spaceId), eq(reports.id, f.reportId)));
    // set to Manual since the sign-off: the file stays in the history, nothing is sent
    if (!r || r.mode !== "automatic" || !r.destinationId) return;
    const [d] = await tx.select().from(reportDestinations).where(and(eq(reportDestinations.spaceId, spaceId), eq(reportDestinations.id, r.destinationId)));
    if (d) await queueSend(tx, f, d, r.folder, null);
  }, on);
}

/** POST …/reports/files/:id/send: a Final file sent again, to the report's connection or the one named. */
export function sendAgain(ctx: Ctx, fileId: string, b: SendReportFileBody): Promise<ReportSendDto> {
  return inSpace(ctx, async (tx, spaceId) => {
    const [f] = await tx.select().from(reportFiles).where(and(eq(reportFiles.spaceId, spaceId), eq(reportFiles.id, fileId), eq(reportFiles.sample, false)));
    if (!f) throw notFound("report");
    if (f.status !== "ready") throw new ApiError("invalid_state", f.status === "removed" ? "This file was removed after its retention, so it can't be sent." : "Only a file that is ready can be sent.");
    if (!f.final) throw new ApiError("invalid_state", "Only a Final file is sent: every date in it must be signed off.");
    const [r] = await tx.select().from(reports).where(and(eq(reports.spaceId, spaceId), eq(reports.id, f.reportId!)));
    const to = b.destinationId ?? r!.destinationId;
    if (!to) throw new ApiError("bad_request", "Pick the connection to send it to.");
    const d = await ownDestination(tx, spaceId, to);
    const row = await queueSend(tx, f, d, b.folder ?? (to === r!.destinationId ? r!.folder : ""), ctx.user.id);
    await recordActivity(tx, ctx, { action: "report.send", target: { type: "report", id: r!.id, label: r!.name }, after: { sendId: row.id, fileId: f.id, from: f.fromDate, to: f.toDate, connection: d.name, path: row.path } });
    return (await sendDtos(tx, spaceId, [row]))[0]!;
  });
}

async function sendDtos(tx: InTx, spaceId: string, rows: SendRow[]): Promise<ReportSendDto[]> {
  if (!rows.length) return [];
  const fs = await tx.select({ id: reportFiles.id, fileName: reportFiles.fileName, from: reportFiles.fromDate, to: reportFiles.toDate }).from(reportFiles)
    .where(and(eq(reportFiles.spaceId, spaceId), inArray(reportFiles.id, [...new Set(rows.map((r) => r.fileId))])));
  const uIds = [...new Set(rows.flatMap((r) => (r.askedBy ? [r.askedBy] : [])))];
  const us = uIds.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, uIds)) : [];
  return rows.map((r) => {
    const f = fs.find((x) => x.id === r.fileId);
    return {
      id: r.id, reportId: r.reportId, fileId: r.fileId, fileName: f?.fileName ?? "", from: f?.from ?? "", to: f?.to ?? "", destination: r.destinationName, path: r.path,
      status: r.status as ReportSendDto["status"], attempts: r.attempts, error: r.error, nextTryAt: r.status === "queued" ? r.nextTryAt?.toISOString() ?? null : null,
      by: r.askedBy ? { kind: "user" as const, name: us.find((u) => u.id === r.askedBy)?.name ?? "Unknown user" } : { kind: "signoff" as const },
      at: r.createdAt.toISOString(), sentAt: r.sentAt?.toISOString() ?? null,
    };
  });
}

/** GET …/reports/sends: the space's sends, newest first (a report's with `report`). */
export function listSends(ctx: Ctx, q: ReportSendListQuery): Promise<Page<ReportSendDto>> {
  return inSpace(ctx, async (tx, spaceId) => {
    const where = and(eq(reportSends.spaceId, spaceId), q.report ? eq(reportSends.reportId, q.report) : undefined, q.status?.length ? inArray(reportSends.status, q.status) : undefined);
    const page = await pageQuery({
      rows: tx.select().from(reportSends).where(where).$dynamic(), count: tx.select(one).from(reportSends).where(where).$dynamic(),
      orderBy: sortSql(q.sort, { at: reportSends.createdAt }, "-at", reportSends.id), query: q, map: (r) => r, on: tx,
    });
    return { ...page, items: await sendDtos(tx, spaceId, page.items) };
  });
}

// ---- The worker

/** Failures that trying again can't mend: who signs in, which server it is, where the file goes. */
const LASTING = new Set<FileServerErrorKind>(["login", "host_key", "tls", "not_found"]);
/** One upload at most this long (a report file is small; a stalled transfer ends sooner by itself). */
const SEND_SECONDS = 20 * 60;
/** A send whose row hasn't moved for this long while `sending` is taken as abandoned (its worker died). */
export const SEND_STALE_MS = 45 * 60_000;

/**
 * The worker's handler: one try of send `sendId`. A send that is sent or failed is left; one another worker is on is
 * too. A passing failure queues the next try (REPORT_SEND_RETRY_MINUTES after the first), then it is failed for good.
 */
export async function sendFile(on: Tx, spaceId: string, sendId: string, env = loadWorkerConfig(process.env), now = Date.now()): Promise<void> {
  const scope = { spaceIds: [spaceId], userId: null };
  const got = await withSpace(scope, async (tx) => {
    const [s] = await tx.select().from(reportSends).where(and(eq(reportSends.spaceId, spaceId), eq(reportSends.id, sendId))).for("update");
    if (!s || s.status === "sent" || s.status === "failed") return null;
    if (s.status === "sending" && s.updatedAt.getTime() > now - SEND_STALE_MS) return null;
    // a try queued for later that was delivered early (a redelivery) waits for its time
    if (s.status === "queued" && s.nextTryAt && s.nextTryAt.getTime() > now + 5000) return null;
    const [f] = await tx.select().from(reportFiles).where(and(eq(reportFiles.spaceId, spaceId), eq(reportFiles.id, s.fileId)));
    const [d] = s.destinationId ? await tx.select().from(reportDestinations).where(and(eq(reportDestinations.spaceId, spaceId), eq(reportDestinations.id, s.destinationId))) : [];
    const [sp] = await tx.select({ code: spaces.code }).from(spaces).where(eq(spaces.id, spaceId));
    await tx.update(reportSends).set({ status: "sending", attempts: s.attempts + 1, nextTryAt: null, updatedAt: new Date(now) }).where(eq(reportSends.id, s.id));
    return { s: { ...s, attempts: s.attempts + 1 }, f, d, code: sp!.code };
  }, on);
  if (!got) return;
  const { s, f, d, code } = got;
  const set = (patch: Partial<SendRow>) => withSpace(scope, (tx) => tx.update(reportSends).set({ ...patch, updatedAt: new Date() }).where(eq(reportSends.id, s.id)), on);
  const fail = (error: string) => set({ status: "failed", error }).then(() => {});
  if (!d) return fail("The connection was deleted. Send the file again to another one.");
  if (!f || f.status !== "ready") return fail("The file is no longer kept, so it can't be sent.");
  const local = fileOnDisk(await reportsDirOf(env.INBOX_ROOTS, code, false), f);
  if (!(await stat(local).catch(() => null))) return fail("The file is no longer kept, so it can't be sent.");
  try {
    await deadline(SEND_SECONDS, (stop) => withServer(serverOf(d.options as Options), secretOf(d), (srv) => srv.upload(local, s.path), stop));
    await set({ status: "sent", error: null, sentAt: new Date() });
  } catch (e) {
    const server = e instanceof FileServerError ? e : null;
    const why = server ? said(server) : "The send stopped on an internal error.";
    if (!server) log.error({ err: e instanceof Error ? { name: e.name } : { type: typeof e }, sendId: s.id }, "report send failed");
    else log.warn({ sendId: s.id, kind: server.kind, code: server.code, attempt: s.attempts }, "report send failed");
    const wait = server && LASTING.has(server.kind) ? undefined : REPORT_SEND_RETRY_MINUTES[s.attempts - 1];
    if (wait === undefined) return fail(server && LASTING.has(server.kind) ? why : `${why} Tried ${s.attempts} times.`);
    const at = new Date(Date.now() + wait * 60_000);
    await withSpace(scope, async (tx) => {
      await tx.update(reportSends).set({ status: "queued", error: why, nextTryAt: at, updatedAt: new Date() }).where(eq(reportSends.id, s.id));
      await enqueue(QUEUES.reportsSend, { spaceId, sendId: s.id }, { key: s.id, startAfter: at, tx });
    }, on);
  }
}

/**
 * The janitor's part: a send left `sending` by a dead worker, or queued with its job lost, is queued again; an
 * automatic file that is ready but was never handed to a send (the worker died in between) gets its send.
 */
export async function reviveSends(on: Tx, now = Date.now()): Promise<number> {
  let n = 0;
  for (const s of await on.select({ id: spaces.id }).from(spaces)) {
    const scope = { spaceIds: [s.id], userId: null };
    const stuck = await withSpace(scope, (tx) => tx.select({ id: reportSends.id }).from(reportSends).where(and(eq(reportSends.spaceId, s.id), sql`(
      (${reportSends.status} = 'sending' and ${reportSends.updatedAt} < ${new Date(now - SEND_STALE_MS)})
      or (${reportSends.status} = 'queued' and coalesce(${reportSends.nextTryAt}, ${reportSends.updatedAt}) < ${new Date(now - 30 * 60_000)}))`)).limit(500), on);
    for (const x of stuck) {
      await withSpace(scope, async (tx) => {
        await tx.update(reportSends).set({ status: "queued", nextTryAt: null, updatedAt: new Date(now) }).where(eq(reportSends.id, x.id));
        await enqueue(QUEUES.reportsSend, { spaceId: s.id, sendId: x.id }, { key: x.id, tx });
      }, on);
      n++;
    }
    const unsent = await withSpace(scope, (tx) => tx.select({ id: reportFiles.id }).from(reportFiles).where(and(eq(reportFiles.spaceId, s.id), eq(reportFiles.auto, true), eq(reportFiles.status, "ready"),
      sql`${reportFiles.readyAt} between ${new Date(now - 7 * 86400_000)} and ${new Date(now - 10 * 60_000)}`,
      notExists(tx.select(one).from(reportSends).where(and(eq(reportSends.fileId, reportFiles.id), isNull(reportSends.askedBy)))))).limit(500), on);
    for (const f of unsent) await sendIfAuto(on, s.id, f.id);
  }
  return n;
}

/** Files of these reports that need someone: their newest send failed, or the app couldn't make them at sign-off. */
export async function failedByReport(tx: InTx, spaceId: string, reportIds?: readonly string[]): Promise<Map<string, number>> {
  const mine = reportIds ? inArray(reportSends.reportId, [...reportIds]) : undefined;
  if (reportIds && !reportIds.length) return new Map();
  const later = alias(reportSends, "later");
  const sends = await tx.select({ r: reportSends.reportId, n: sql<number>`count(distinct ${reportSends.fileId})::int` }).from(reportSends)
    .where(and(eq(reportSends.spaceId, spaceId), mine, eq(reportSends.status, "failed"),
      notExists(tx.select(one).from(later).where(and(eq(later.fileId, reportSends.fileId), gt(later.createdAt, reportSends.createdAt)))))).groupBy(reportSends.reportId);
  const files = await tx.select({ r: reportFiles.reportId, n: count() }).from(reportFiles)
    .where(and(eq(reportFiles.spaceId, spaceId), reportIds ? inArray(reportFiles.reportId, [...reportIds]) : undefined, eq(reportFiles.auto, true), eq(reportFiles.status, "failed"))).groupBy(reportFiles.reportId);
  const out = new Map<string, number>();
  for (const x of [...sends, ...files]) if (x.r) out.set(x.r, (out.get(x.r) ?? 0) + Number(x.n));
  return out;
}

/** GET …/reports/delivery/summary: how many files of the space need someone (the Reports page's alert). */
export function deliverySummary(ctx: Ctx): Promise<{ failed: number; reports: number }> {
  return inSpace(ctx, async (tx, spaceId) => {
    const m = await failedByReport(tx, spaceId);
    return { failed: [...m.values()].reduce((a, b) => a + b, 0), reports: m.size };
  });
}
