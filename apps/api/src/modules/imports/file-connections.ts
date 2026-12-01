// A file feed's own server (spec 2026-12-01 §4, owner 1 Dec: one connection per feed): import_connections scope `feed`,
// engine ftp | sftp. The password, or the SFTP private key and its passphrase, are one JSON secret encrypted with
// DATA_ENCRYPTION_KEY (kernel/crypto.ts, v1:), never answered nor logged. An SFTP server's host key is pinned when the
// user saves the fingerprint Test connection showed; a server answering with another key is refused (before the
// password or key is sent) until someone confirms the new one. A test or a detect lists or reads the folder of the feed's
// location for a date; 20 a minute per user each, one log line without the user, password or key.
import { and, eq, inArray, sql } from "drizzle-orm";
import path from "node:path";
import type {
  ImportFileConnectionBody, ImportFileConnectionDto, ImportFileConnectionTyped, ImportFileDetectBody, ImportFileDetectDto, ImportFileFeedSpec, ImportFileLocation, ImportFileMembersBody, ImportFileTestBody,
  ImportFileTestDto,
} from "@starterkit/shared/contracts/imports";
import type { ImportFilePackage, ImportZipDto } from "@starterkit/shared/contracts/import-zip";
import { FILE_ENGINE_LABEL } from "@starterkit/shared/import-files";
import type { ImportReportDetectDto } from "@starterkit/shared/contracts/import-report";
import { REPORT_SAMPLE_BYTES, REPORT_UPLOAD_TAIL } from "@starterkit/shared/import-report";
import { decryptSecret, encryptSecret } from "../../kernel/crypto";
import { db, type Tx } from "../../kernel/db";
import { ApiError, notFound, tooManyAttempts } from "../../kernel/errors";
import { log } from "../../kernel/log";
import { recordActivity } from "../audit";
import { type Ctx, RateLimiter, retryText } from "../auth";
import { detect } from "../ingest";
import { FileServerError, type ServerOptions, type ServerSecret, ServerStop, withServer } from "./file-server";
import { listing, look, lookProblem, remotePath } from "./file-source";
import { importConnections, importFeeds } from "./schema";
import { keptCopy } from "./files";
import { pickMembers, zipDto, zipLimits } from "./packages";
import { memberSample, memberToRead, withServerZip, zipBadRequest } from "./package-reads";
import { fileSource, readZipDirectory, type ZipSource } from "./zip";
import { detectBounded } from "./report-detect-run";
import { guessEncoding, sampleOfBytes } from "./report-file";
import { yesterday } from "./staging/history";
import { history } from "./staging/history-table";
import { staging } from "./staging/pool";

/** What the form shows and the server needs, apart from the secret. */
export type FileOptions = Omit<ImportFileConnectionBody, "password" | "privateKey" | "passphrase">;
type Row = typeof importConnections.$inferSelect;

const OPTION_KEYS = ["engine", "host", "port", "user", "tls", "auth", "connectTimeoutSeconds", "hostKey"] as const;
const optionsOf = (b: FileOptions | ImportFileConnectionTyped): FileOptions =>
  Object.fromEntries(OPTION_KEYS.map((k) => [k, k === "hostKey" ? (b.hostKey ?? null) : b[k]])) as FileOptions;
const serverOf = (o: FileOptions, hostKey: string | null = o.hostKey): ServerOptions =>
  ({ engine: o.engine, host: o.host, port: o.port, user: o.user, tls: o.tls, connectTimeoutSeconds: o.connectTimeoutSeconds, hostKey });

/** A test's or a detect's deadline in all, under the web's 10 s wait for an answer. */
const TEST_SECONDS = 9;
/**
 * A report detect's read of the server's file (its first 8 MB) at most; then detect's thread (DETECT_THREAD_MS): together
 * under the web's 60 s wait for these routes (REPORT_DETECT_DEADLINE_MS in packages/shared/src/body-limit.ts).
 */
const REPORT_READ_SECONDS = 30;
const tests = new RateLimiter("import-file-test", 20, 60_000);
/** Detects (a table's or a report's, from the server, a kept copy or an upload): 20 a minute per user. */
export const detects = new RateLimiter("import-file-detect", 20, 60_000);
/** A detect reads the file's first lines: at most this many bytes, cut at DETECT_LINES lines (as sampleOfFile). */
const DETECT_BYTES = 4 * 1024 * 1024, DETECT_LINES = 2000;

/** What the encrypted secret holds: the server's (a password, or a key and its passphrase) and a package's zip password. */
type Stored = ServerSecret & { zipPassword?: string };
const storedOf = (r: Row): Stored => JSON.parse(decryptSecret(r.secretEnc)) as Stored;
/** The server's part of the secret only: the zip password never goes to a server. */
const serverSecret = (s: Stored): ServerSecret => {
  const { zipPassword: _, ...rest } = s;
  return rest;
};

const dto = (r: Row): ImportFileConnectionDto => {
  const o = r.options as FileOptions;
  return { id: r.id, feedId: r.feedId!, ...o, hostKey: o.hostKey ?? null, zipPassword: !!storedOf(r).zipPassword, updatedAt: r.updatedAt.toISOString() };
};

async function rowOf(feedId: string, on: Tx = db): Promise<Row | null> {
  const [r] = await on.select().from(importConnections).where(and(eq(importConnections.scope, "feed"), eq(importConnections.feedId, feedId)));
  return r ?? null;
}

/** The feed, which must be a file feed: 404 when there is none, 409 for a host feed (it reads the DWH through the host connection). */
async function fileFeed(on: Tx, feedId: string, lock = false): Promise<typeof importFeeds.$inferSelect> {
  const q = on.select().from(importFeeds).where(eq(importFeeds.id, feedId));
  const [f] = lock ? await q.for("update") : await q;
  if (!f) throw notFound("import feed");
  if (f.kind !== "file") throw new ApiError("invalid_state", "A host feed reads the DWH through the host connection, not a server of its own.");
  return f;
}

/** GET /v1/imports/feeds/:id/connection: the file feed's server (never its secret); 404 before one is saved. */
export async function feedConnection(feedId: string): Promise<ImportFileConnectionDto> {
  await fileFeed(db, feedId);
  const r = await rowOf(feedId);
  if (!r) throw notFound("feed connection");
  return dto(r);
}

/** The file feeds (of `ids`) that have a server saved. */
export async function feedsWithConnection(on: Tx = db, ids?: readonly string[]): Promise<Set<string>> {
  if (ids && !ids.length) return new Set();
  const rows = await on.select({ feedId: importConnections.feedId }).from(importConnections)
    .where(and(eq(importConnections.scope, "feed"), ids ? inArray(importConnections.feedId, [...ids]) : undefined));
  return new Set(rows.map((r) => r.feedId!));
}

/**
 * The saved server and its secret, for a run or a preview, and the zip password stored with them (a package's, spec
 * 2026-12-01 §6: used only on files from this feed's own server); null when none is saved.
 */
export async function feedCredential(feedId: string, on: Tx = db): Promise<{ options: FileOptions; server: ServerOptions; secret: ServerSecret; zipPassword: string | null } | null> {
  const r = await rowOf(feedId, on);
  if (!r) return null;
  const options = r.options as FileOptions;
  const stored = storedOf(r);
  return { options, server: serverOf(options), secret: serverSecret(stored), zipPassword: stored.zipPassword ?? null };
}

/** The secret a typed connection carries for its sign-in, or null when it carries none. */
function typedSecret(b: Pick<ImportFileConnectionTyped, "auth" | "password" | "privateKey" | "passphrase">): ServerSecret | null {
  if (b.auth === "password") return b.password ? { password: b.password } : null;
  return b.privateKey ? { privateKey: b.privateKey, ...(b.passphrase ? { passphrase: b.passphrase } : {}) } : null;
}
/**
 * Whether typed settings name the stored server and user (engine, host, port, user): only then may the stored secret go
 * there (PO REC-F2a, as a source's connection). Anything else needs the secret typed again.
 */
const sameServer = (a: Pick<FileOptions, "engine" | "host" | "port" | "user">, b: Pick<FileOptions, "engine" | "host" | "port" | "user">) =>
  a.engine === b.engine && a.host === b.host && a.port === b.port && a.user === b.user;
const typeAgain = (auth: "password" | "key") => new ApiError("bad_request", auth === "password"
  ? "Type the password again: the saved one goes only to the server and user it was saved for."
  : "Paste the private key again: the saved one goes only to the server and user it was saved for.");

/** Whether a stored secret serves this sign-in (a switch between password and key needs the new one). */
const fits = (s: ServerSecret, auth: "password" | "key") => (auth === "password" ? !!s.password : !!s.privateKey);

/**
 * PUT /v1/imports/feeds/:id/connection: the file feed's server. The first save, or a switch between password and key,
 * needs the secret; left out, the stored one stays. One `import.file_connection_save` entry with what changed (the
 * pinned host key's fingerprints before and after), `password: true` / `privateKey: true` when replaced.
 */
export async function saveFeedConnection(ctx: Ctx, feedId: string, b: ImportFileConnectionBody): Promise<ImportFileConnectionDto> {
  return db.transaction(async (tx) => {
    const feed = await fileFeed(tx, feedId, true);
    const [cur] = await tx.select().from(importConnections).where(and(eq(importConnections.scope, "feed"), eq(importConnections.feedId, feedId))).for("update");
    const next = optionsOf(b);
    const typed = typedSecret(b);
    const all = cur ? storedOf(cur) : null;
    const stored = all ? serverSecret(all) : null;
    if (!typed && !(stored && fits(stored, b.auth))) {
      throw new ApiError("bad_request", b.auth === "password" ? "Enter the password: the server has none saved for this feed." : "Paste the private key: the server has none saved for this feed.");
    }
    const before = cur ? (cur.options as FileOptions) : null;
    // the stored secret stays only with the server and user it was saved for
    if (!typed && before && !sameServer(before, next)) throw typeAgain(b.auth);
    const changed = OPTION_KEYS.filter((k) => !before || before[k] !== next[k]);
    // the zip password: typed = replaced, null = removed, left out = kept, but only while the server and user stay (it
    // is reused only for this feed's files from the server it was saved with)
    const keptZip = all?.zipPassword && b.zipPassword === undefined && before && sameServer(before, next) ? all.zipPassword : undefined;
    const zip = b.zipPassword === undefined ? keptZip : b.zipPassword ?? undefined;
    const zipChanged = (zip ?? null) !== (all?.zipPassword ?? null);
    if (cur && !changed.length && !typed && !zipChanged) return dto(cur);
    const server = typed ?? stored!;
    const secretEnc = typed || zipChanged ? encryptSecret(JSON.stringify({ ...server, ...(zip ? { zipPassword: zip } : {}) })) : cur!.secretEnc;
    let row: Row;
    if (cur) {
      [row] = await tx.update(importConnections).set({ engine: next.engine, options: next, secretEnc, updatedAt: sql`now()`, updatedBy: ctx.user.id })
        .where(eq(importConnections.id, cur.id)).returning() as [Row];
    } else {
      [row] = await tx.insert(importConnections).values({ id: Bun.randomUUIDv7(), scope: "feed", feedId, engine: next.engine, options: next, secretEnc, updatedBy: ctx.user.id }).returning() as [Row];
    }
    const pick = (o: FileOptions | null) => (o ? Object.fromEntries(changed.map((k) => [k, o[k]])) : null);
    await recordActivity(tx, ctx, {
      action: "import.file_connection_save", target: { type: "import_feed", id: feedId, label: feed.name },
      before: pick(before), after: { ...pick(next), ...(typed?.password ? { password: true } : {}), ...(typed?.privateKey ? { privateKey: true } : {}), ...(zipChanged ? { zipPassword: !!zip } : {}) },
    });
    return dto(row);
  });
}

/** The server a test or a detect goes to: the typed one (its secret, else the feed's stored one), or the feed's saved one. */
/**
 * `zipPassword`: the one typed with the server, else the stored one, but only for the stored server and user (a server
 * typed with fresh credentials never gets the stored zip password: it can't be tried on someone else's zip).
 */
export async function targetOf(feedId: string | null, typed: ImportFileConnectionTyped | undefined): Promise<{ options: FileOptions; secret: ServerSecret; expected: string | null; zipPassword: string | null }> {
  const saved = feedId ? await feedCredential(feedId) : null;
  if (typed) {
    const fresh = typedSecret(typed);
    if (fresh) {
      // credentials typed now: the key is the one typed (confirmed on screen), else any key, shown so it can be confirmed
      return { options: optionsOf(typed), secret: fresh, expected: typed.engine === "sftp" ? (typed.hostKey ?? null) : null, zipPassword: typed.zipPassword ?? null };
    }
    if (!saved || !fits(saved.secret, typed.auth)) throw new ApiError("bad_request", typed.auth === "password" ? "Enter the password to test the server." : "Paste the private key to test the server.");
    if (!sameServer(saved.options, optionsOf(typed))) throw typeAgain(typed.auth);
    // the stored secret: only to the server whose key was pinned with it (no key can turn the check off)
    return { options: optionsOf(typed), secret: saved.secret, expected: typed.engine === "sftp" ? saved.options.hostKey : null, zipPassword: typed.zipPassword ?? saved.zipPassword };
  }
  if (!saved) throw new ApiError("invalid_state", "Save the feed's server first.");
  return { options: saved.options, secret: saved.secret, expected: saved.options.hostKey, zipPassword: saved.zipPassword };
}

/** A server as typed with its secret (a new feed's preview); 400 without the secret. */
export function typedServer(t: ImportFileConnectionTyped): { server: ServerOptions; secret: ServerSecret; zipPassword: string | null } {
  const secret = typedSecret(t);
  if (!secret) throw new ApiError("bad_request", t.auth === "password" ? "Enter the server's password." : "Paste the server's private key.");
  return { server: serverOf(optionsOf(t)), secret, zipPassword: t.zipPassword ?? null };
}

/** `serverOf` for the other files of the module (a package's cache key names the server and user). */
export const serverOptionsOf = (o: FileOptions, hostKey: string | null = o.hostKey): ServerOptions => serverOf(o, hostKey);

/**
 * `run` within `seconds`, else a timeout: when it gives up, the work's connections are closed and no retry starts (its
 * ServerStop), so nothing is left talking to the server after the answer.
 */
export async function deadline<T>(seconds: number, run: (stop: ServerStop) => Promise<T>): Promise<T> {
  const stop = new ServerStop();
  let timer: Timer | undefined;
  try {
    return await Promise.race([run(stop), new Promise<never>((_, fail) => { timer = setTimeout(() => { stop.stop(); fail(new FileServerError("timeout", "deadline")); }, seconds * 1000); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST /v1/imports/feeds/:id/connection/test and /v1/imports/file-connections/test: connects (an SFTP server's key
 * checked against the one expected first: the pinned or typed one) and lists the folder of the location on the date
 * (yesterday by default; the home folder without a location). A failure answers ok false with one fixed sentence.
 */
export async function testFileServer(ctx: Ctx, feedId: string | null, b: ImportFileTestBody): Promise<ImportFileTestDto> {
  const wait = await tests.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  if (feedId) await fileFeed(db, feedId);
  const t = await targetOf(feedId, b.connection);
  const date = b.date ?? yesterday();
  let result = "error";
  const empty = { folder: null, pattern: null, path: null, files: [], truncated: false };
  try {
    const out = await deadline(TEST_SECONDS, (stop) => withServer(serverOf(t.options, t.expected), t.secret, async (srv) => {
      if (!b.location) {
        const files = await srv.list(".");
        const l = { path: ".", folder: ".", pattern: "", matches: [], files };
        return { hostKey: srv.hostKey, ...listing(l), folder: ".", pattern: null, path: null };
      }
      const l = await look(srv, b.location, date);
      return { hostKey: srv.hostKey, ...listing(l), folder: l.folder, pattern: l.pattern, path: l.path };
    }, stop));
    result = "ok";
    const what = t.options.engine === "sftp" && !t.expected ? " Check the host key below and confirm it."
      : t.options.engine === "ftp" && !t.options.tls ? " Plain FTP: the password and the files cross the network unencrypted. Turn on explicit TLS if the server offers it." : "";
    return { ok: true, message: `Connected to the ${FILE_ENGINE_LABEL[t.options.engine]} server.${what}`, code: null, hostKeyChanged: false, ...out };
  } catch (e) {
    if (!(e instanceof FileServerError)) throw e;
    result = e.kind;
    const shown = (e as { shown?: string }).shown ?? null;
    return { ok: false, message: e.message, code: e.code, hostKey: shown, hostKeyChanged: e.kind === "host_key", ...empty };
  } finally {
    log.info({ userId: ctx.user.id, feedId, engine: t.options.engine, host: t.options.host, port: t.options.port, result }, "import file server test");
  }
}

/** The first `lines` lines of `b` (the whole of it when shorter). */
function firstLines(b: Uint8Array, lines: number): Uint8Array {
  let n = 0;
  for (let i = 0; i < b.length; i++) if (b[i] === 10 && ++n === lines) return b.subarray(0, i + 1);
  return b;
}

/**
 * POST /v1/imports/file-detect and /v1/imports/feeds/:id/detect: the date's one file read as a sample (its first 2,000
 * lines, 4 MB at most) and how the Sources file reader proposes to read it (ingest's detect). No file, several, or a
 * server that can't be reached: 400 with why.
 */
export async function detectFile(ctx: Ctx, feedId: string | null, b: ImportFileDetectBody): Promise<ImportFileDetectDto> {
  const wait = await detects.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  if (feedId) await fileFeed(db, feedId);
  const t = await targetOf(feedId, b.connection);
  const pkg = b.location.package;
  const password = b.zipPassword ?? t.zipPassword;
  let result = "error";
  try {
    // a package's kept zip (a saved feed's imported date, the same file): no server, no download
    const kept = pkg && feedId && !b.connection ? await keptOf(await fileFeed(db, feedId), b.date, b.location) : null;
    const got = kept ? await (async () => {
      const z = await sampleMember(fileSource(kept.local), { name: path.posix.basename(kept.path), path: kept.path, size: Bun.file(kept.local).size, from: "kept" }, pkg!, b.date, b.member, password, DETECT_BYTES);
      return { path: kept.path, name: z.zip.member!, size: z.size, head: { bytes: z.head, complete: z.complete }, zip: z.zip };
    })() : await deadline(pkg ? REPORT_READ_SECONDS : TEST_SECONDS, (stop) => withServer(serverOf(t.options, t.expected), t.secret, async (srv) => {
      const l = await look(srv, b.location, b.date);
      const problem = lookProblem(l);
      if (problem) return { problem: problem.message };
      const f = l.matches[0]!;
      const path = remotePath(l.folder, f.name);
      if (pkg) {
        // a package: the date's zip downloaded (the longer deadline of these reads), the member asked for (else the first the pattern picks) read as the file
        return withServerZip(srv, path, async (src) => {
          const z = await sampleMember(src, { name: f.name, path, size: f.size, from: "server" }, pkg, b.date, b.member, password, DETECT_BYTES);
          return { path, name: z.zip.member!, size: z.size, head: { bytes: z.head, complete: z.complete }, zip: z.zip };
        });
      }
      const head = await srv.head(path, DETECT_BYTES);
      return { path, name: f.name, size: f.size, head, zip: null };
    }, stop));
    if ("problem" in got) { result = "no_file"; throw new ApiError("bad_request", got.problem); }
    result = "ok";
    const sample = firstLines(got.head.bytes, DETECT_LINES);
    const found = detect({ head: sample, tail: null, size: got.head.complete && sample.length === got.head.bytes.length ? sample.length : Math.max(got.size, sample.length + 1), name: got.name });
    return { file: { path: got.path, size: got.size }, detect: found, zip: got.zip };
  } catch (e) {
    if (e instanceof FileServerError) { result = e.kind; throw new ApiError("bad_request", e.message); }
    throw e;
  } finally {
    log.info({ userId: ctx.user.id, feedId, engine: t.options.engine, host: t.options.host, date: b.date, result }, "import file detect");
  }
}

/**
 * POST /v1/imports/file-detect/report and /v1/imports/feeds/:id/detect/report (spec 2026-12-01 §7.2): the date's file
 * read as a report sample and the reading detect proposes. A saved feed's date already imported is read from its kept copy
 * (its first REPORT_SAMPLE_BYTES and its last REPORT_UPLOAD_TAIL bytes, no server needed); otherwise the server's file,
 * its first REPORT_SAMPLE_BYTES. The sample holds card numbers in full (import.manage, §10); nothing is kept.
 */
export async function detectReportFile(ctx: Ctx, feedId: string | null, b: ImportFileDetectBody): Promise<ImportReportDetectDto> {
  const wait = await detects.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  const feed = feedId ? await fileFeed(db, feedId) : null;
  let result = "error";
  let engine: string | null = null;
  const pkg = b.location.package;
  try {
    const kept = feed && !b.connection ? await keptOf(feed, b.date, b.location) : null;
    if (kept && pkg) {
      // a package's kept zip: its member read from it (the feed's stored zip password, or one typed for this read)
      const password = b.zipPassword ?? (await feedCredential(feed!.id))?.zipPassword ?? null;
      const z = await sampleMember(fileSource(kept.local), { name: path.posix.basename(kept.path), path: kept.path, size: Bun.file(kept.local).size, from: "kept" }, pkg, b.date, b.member, password, REPORT_SAMPLE_BYTES);
      result = "ok";
      return withMemberNote(await reportDetectDto({ name: z.zip.member!, size: z.size, path: kept.path, from: "kept" }, z.head, null, z.complete), z);
    }
    if (kept) {
      const f = Bun.file(kept.local);
      const size = f.size;
      const whole = size <= REPORT_SAMPLE_BYTES;
      const head = new Uint8Array(await f.slice(0, whole ? size : REPORT_SAMPLE_BYTES).arrayBuffer());
      const tail = whole ? null : new Uint8Array(await f.slice(Math.max(REPORT_SAMPLE_BYTES, size - REPORT_UPLOAD_TAIL), size).arrayBuffer());
      result = "ok";
      return await reportDetectDto({ name: kept.name, size, path: kept.path, from: "kept" }, head, tail, whole);
    }
    const t = await targetOf(feedId, b.connection);
    engine = t.options.engine;
    const password = b.zipPassword ?? t.zipPassword;
    const got = await deadline(REPORT_READ_SECONDS, (stop) => withServer(serverOf(t.options, t.expected), t.secret, async (srv) => {
      const l = await look(srv, b.location, b.date);
      const problem = lookProblem(l);
      if (problem) return { problem: problem.message };
      const f = l.matches[0]!;
      const path = remotePath(l.folder, f.name);
      if (pkg) {
        return withServerZip(srv, path, async (src) => {
          const z = await sampleMember(src, { name: f.name, path, size: f.size, from: "server" }, pkg, b.date, b.member, password, REPORT_SAMPLE_BYTES);
          return { path, name: z.zip.member!, size: z.size, head: { bytes: z.head, complete: z.complete }, tail: null, zip: z.zip };
        });
      }
      return { path, name: f.name, size: f.size, head: await srv.head(path, REPORT_SAMPLE_BYTES), tail: null, zip: null };
    }, stop));
    if ("problem" in got) { result = "no_file"; throw new ApiError("bad_request", got.problem); }
    result = "ok";
    const dto = await reportDetectDto({ name: got.name, size: got.size, path: got.path, from: "server" }, got.head.bytes, got.tail, got.head.complete);
    return got.zip ? withMemberNote(dto, { complete: got.head.complete, zip: got.zip }) : { ...dto, zip: null };
  } catch (e) {
    if (e instanceof FileServerError) { result = e.kind; throw new ApiError("bad_request", e.message); }
    throw e;
  } finally {
    log.info({ userId: ctx.user.id, feedId, engine, date: b.date, result }, "import report detect");
  }
}

/**
 * Whether an edited location names the file a saved one does (its path, and whether it is a zip): only then is the saved
 * feed's kept copy that file. A zip's member pattern, take and password don't change the zip's bytes.
 */
export const sameFile = (saved: Pick<ImportFileLocation, "path" | "package"> | undefined, edited: Pick<ImportFileLocation, "path" | "package">): boolean =>
  !!saved && saved.path.trim() === edited.path.trim() && !!saved.package === !!edited.package;

/**
 * A feed's kept copy of the date's imported version (its local file, name and server path), or null (none, purged,
 * staging unreachable, or the location as edited names another file than the saved one: the server is read then).
 */
async function keptOf(feed: typeof importFeeds.$inferSelect, date: string, location: Pick<ImportFileLocation, "path" | "package">): Promise<{ local: string; name: string; path: string } | null> {
  const spec = feed.spec as ImportFileFeedSpec;
  if (!sameFile(spec.location, location)) return null;
  try {
    const h = history();
    const [v] = await staging().select({ name: h.fileName, hash: h.fileHash, path: h.remotePath }).from(h)
      .where(and(eq(h.source, spec.historySource), eq(h.fileDate, date), eq(h.status, "IMPORTED"))).limit(1);
    // a package's version names its zip and members ("PKG.zip: A.TXT"): its kept file is the zip, named by its server path
    const name = v ? keptName(spec, v.name, v.path) : null;
    const local = v && name ? await keptCopy(feed.id, date, v.hash.trim(), name) : null;
    return v && local ? { local, name: name!, path: v.path ?? v.name } : null;
  } catch {
    return null;
  }
}

/** The detect answer for a sample's bytes (`complete`: they are the whole file). */
export async function reportDetectDto(file: ImportReportDetectDto["file"], head: Uint8Array, tail: Uint8Array | null, complete: boolean): Promise<ImportReportDetectDto> {
  const encoding = guessEncoding(head);
  const sample = await sampleOfBytes(head, tail, complete, encoding);
  const p = await detectBounded(sample, encoding);
  return { file, sample: { lines: sample.lines, tailFrom: sample.tailFrom, tailLine: sample.tailLine, complete: sample.complete }, format: p.format, kinds: p.kinds, context: p.context, notes: p.notes };
}

/** The name a version's kept file has: a plain file's own, a package's zip (the last part of its server path). */
export const keptName = (spec: ImportFileFeedSpec, fileName: string, remote: string | null): string | null =>
  (spec.location?.package ? (remote ? path.posix.basename(remote) : null) : fileName);

/**
 * A package's member read as a detect sample: the zip's directory, the members the pattern picks for `date`, the member
 * asked for (else the first picked), the whole member up to `headMax` bytes, else its first `headMax` only; a zip or
 * member that can't be read is a 400.
 */
export async function sampleMember(src: ZipSource, file: ImportZipDto["file"], pkg: Pick<ImportFilePackage, "member" | "take">, date: string, wanted: string | undefined, password: string | null, headMax: number) {
  try {
    const members = await readZipDirectory(src, zipLimits());
    const pick = pickMembers(members, pkg, date, file.name);
    const m = memberToRead(members, pick.picked, wanted);
    const s = await memberSample(src, m, password, headMax);
    return { ...s, size: m.size, zip: zipDto(file, members, pick, m.name) };
  } catch (e) {
    return zipBadRequest(e);
  }
}

/**
 * POST /v1/imports/file-members and /v1/imports/feeds/:id/members (spec 2026-12-01 §6): a package's zip of the date (a
 * saved feed's kept copy when its date is imported, else the server's) and its members, which the pattern picks, why the
 * feed couldn't read them as set. The central directory only: no member is read, no password is needed. 400 without a
 * package, without the file, or for a zip that can't be read.
 */
export async function listMembers(ctx: Ctx, feedId: string | null, b: ImportFileMembersBody): Promise<ImportZipDto> {
  const wait = await detects.hit(ctx.user.id);
  if (wait !== null) throw tooManyAttempts(wait, retryText(wait));
  const feed = feedId ? await fileFeed(db, feedId) : null;
  const pkg = b.location.package;
  if (!pkg) throw new ApiError("bad_request", "Say the file is a zip, and which members the feed reads, to list its members.");
  let result = "error";
  try {
    const kept = feed && !b.connection ? await keptOf(feed, b.date, b.location) : null;
    const list = async (src: ZipSource, file: ImportZipDto["file"]) => {
      try {
        const members = await readZipDirectory(src, zipLimits());
        return zipDto(file, members, pickMembers(members, pkg, b.date, file.name));
      } catch (e) {
        return zipBadRequest(e);
      }
    };
    if (kept) {
      result = "ok";
      return await list(fileSource(kept.local), { name: path.posix.basename(kept.path), path: kept.path, size: Bun.file(kept.local).size, from: "kept" });
    }
    const t = await targetOf(feedId, b.connection);
    const got = await deadline(REPORT_READ_SECONDS, (stop) => withServer(serverOf(t.options, t.expected), t.secret, async (srv) => {
      const l = await look(srv, b.location, b.date);
      const problem = lookProblem(l);
      if (problem) return { problem: problem.message };
      const f = l.matches[0]!;
      const p = remotePath(l.folder, f.name);
      return { zip: await withServerZip(srv, p, (src) => list(src, { name: f.name, path: p, size: f.size, from: "server" })) };
    }, stop));
    if ("problem" in got) { result = "no_file"; throw new ApiError("bad_request", got.problem); }
    result = "ok";
    return got.zip;
  } catch (e) {
    if (e instanceof FileServerError) { result = e.kind; throw new ApiError("bad_request", e.message); }
    throw e;
  } finally {
    log.info({ userId: ctx.user.id, feedId, date: b.date, result }, "import zip members");
  }
}

/** A report detect of a member read only in part says so: its end (a file-level total line) isn't in the sample. */
export function withMemberNote(dto: ImportReportDetectDto, z: { complete: boolean; zip: ImportZipDto }): ImportReportDetectDto {
  const notes = z.complete ? dto.notes : [...dto.notes, `The member is over ${REPORT_SAMPLE_BYTES / 1024 / 1024} MB: the sample is its first ${REPORT_SAMPLE_BYTES / 1024 / 1024} MB, so a total line at its end isn't in it. Check the totals on a dry run.`];
  return { ...dto, notes, zip: z.zip };
}
