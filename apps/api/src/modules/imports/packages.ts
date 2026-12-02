// Zip packages of file feeds (spec 2026-12-01 §6, stage 3): one zip per File date at a feed's location, downloaded once a
// day and shared by every feed naming the same zip, then each feed's members read through its own format.
//
// Sharing a download (§6 "downloaded once per date and shared by every feed that names it"). Each feed has its own
// connection (owner, 1 Dec), so "the same zip" is the same engine, host, port, user and (SFTP) host key, the same resolved path and the
// same File date: those make the package's key (SHA-256 of them, so no server or user name lands on disk). A feed's run
// always connects with its own secret and looks at the zip itself (the folder listed, its size held over the ready wait),
// so it only ever reads what its own credentials may read; it then takes, under the package's lock, the copy another
// feed's run downloaded in the last hour (one run window) when that copy's size and server time are the ones it sees now and its bytes still hash
// to the SHA-256 recorded with it, else downloads it (with its own connection) and records it. No credential, zip
// password or connection of one feed is ever used for another: the cache holds only the zip's bytes, as the server
// served them, and each feed decrypts its members with its own password. The lock is a PostgreSQL session lock (kernel/
// locks.ts tryImportPackageLock) on a connection reserved for it, so runs in several worker processes wait for one
// download, and no transaction stays open meanwhile; within one process a promise chain queues them first.
// The feed's own kept copy (files.ts, what preview and detect read later) is a hard link to the shared one.
import { createHash } from "node:crypto";
import { copyFile, link, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SQL } from "bun";
import { drizzle } from "drizzle-orm/bun-sql";
import type { ImportReportTotalsResult } from "@starterkit/shared/contracts/import-report";
import type { ImportFilePackage, ImportZipDto, ImportZipMemberDto, ImportZipReadMemberDto } from "@starterkit/shared/contracts/import-zip";
import type { ImportFileRead } from "@starterkit/shared/contracts/imports";
import { FILE_LIST_MAX, isZipName, nameMatches, resolveMember, ZIP_MEMBERS_MAX, ZIP_RATIO_MAX } from "@starterkit/shared/import-files";
import { importPackageUnlock, tryImportPackageLock } from "../../kernel/locks";
import { type FileServer, FileServerError, type ServerOptions, type ServerStop } from "./file-server";
import { readFileRows, unreadableMessage } from "./file-source";
import { downloadInto, download, fileMaxBytes, filesDir, type Kept, PACKAGES, safeName, sha256File, tooManyRowsMessage } from "./files";
import { reportProblemMessage } from "./report-file";
import type { CardRead } from "./source";
import { memberBytes, readZipDirectory, shownName, ZipError, type ZipLimits, type ZipMember, type ZipSource } from "./zip";

/** What a zip may hold and a date's members may produce: each member up to IMPORT_FILE_MAX_MB, all of them four times that. */
export const zipLimitOverrides: Partial<ZipLimits> = {};
export function zipLimits(): ZipLimits {
  const member = fileMaxBytes();
  return { members: ZIP_MEMBERS_MAX, memberBytes: member, totalBytes: 4 * member, ratio: ZIP_RATIO_MAX, ...zipLimitOverrides };
}

// ---- The shared download

/** The pool a package's lock reserves its connection from (the worker's; set when its handlers are built); null = this process only. */
export const packageLocks: { client: Pick<SQL, "reserve"> | null; waitMs: number; pollMs: number; reuseMs: number } = { client: null, waitMs: 30 * 60_000, pollMs: 500, reuseMs: 60 * 60_000 };

/** Another feed's run held the package's lock past the wait: a run failure, not the server's (Monitoring doesn't call it a connection failure). */
export class PackageBusyError extends Error {
  constructor() {
    super("Another feed's run is still downloading this zip, so this date wasn't read. Try again later: the next run takes it.");
    this.name = "PackageBusyError";
  }
}
const queued = new Map<string, Promise<void>>();

/** `fn` while holding the package's lock: first this process's queue, then the database's session lock (waits, stops with `stop`). */
export async function withPackageLock<T>(key: string, fn: () => Promise<T>, stop?: ServerStop): Promise<T> {
  const before = queued.get(key) ?? Promise.resolve();
  let done!: () => void;
  const mine = before.then(() => new Promise<void>((r) => { done = r; }));
  queued.set(key, mine);
  await before;
  try {
    const client = packageLocks.client;
    if (!client) return await fn();
    const conn = await client.reserve();
    const one = drizzle({ client: conn });
    let held = false;
    try {
      const until = Date.now() + packageLocks.waitMs;
      while (!(held = await tryImportPackageLock(one, key))) {
        if (stop?.stopped) throw new FileServerError("stopped", "stopped");
        if (Date.now() > until) throw new PackageBusyError();
        await Bun.sleep(packageLocks.pollMs);
      }
      return await fn();
    } finally {
      const free = !held || await importPackageUnlock(one, key).then(() => true, () => false);
      // a connection whose unlock failed may still hold the lock: closed, never handed back to the pool holding it
      if (free) conn.release();
      else await (conn as unknown as { close?: () => Promise<void> }).close?.().catch(() => {});
    }
  } finally {
    done();
    if (queued.get(key) === mine) queued.delete(key);
  }
}

/** A package's key: its server (an SFTP server's host key included) and user, its path on the server and its File date (never a secret). */
export const packageKey = (s: Pick<ServerOptions, "engine" | "host" | "port" | "user" | "hostKey">, remotePath: string, date: string): string =>
  createHash("sha256").update(JSON.stringify([s.engine, s.host.toLowerCase(), s.port, s.user, s.engine === "sftp" ? s.hostKey : null, remotePath, date])).digest("hex");

/** What is recorded with a shared copy: the zip as the server listed it when it was downloaded, and its bytes. */
type Meta = { name: string; remoteSize: number; remoteMtime: string | null; downloadedAt: string; size: number; hash: string };
const META = ".package.json";

/** The zip as a feed's look saw it on its server now. */
export type RemoteZip = { path: string; name: string; size: number; mtime: Date | null };

/** A copy downloaded in the last hour whose server size and time are the ones seen now, and whose bytes still hash as recorded. */
async function sharedCopy(base: string, z: RemoteZip, now: number): Promise<{ local: string; size: number; hash: string } | null> {
  if (!z.mtime) return null; // without the server's time, the same size isn't the same file
  const versions = await readdir(base, { withFileTypes: true }).catch(() => []);
  for (const v of versions) {
    if (!v.isDirectory() || !/^[0-9a-f]{64}$/.test(v.name)) continue;
    const meta = await readFile(path.join(base, v.name, META), "utf8").then((t) => JSON.parse(t) as Meta).catch(() => null);
    if (!meta || meta.hash !== v.name || meta.name !== z.name || meta.remoteSize !== z.size || meta.remoteMtime !== z.mtime.toISOString()) continue;
    // one run window: a corrected zip sent later with the same size and second is downloaded again
    const age = now - Date.parse(meta.downloadedAt);
    if (!(age >= 0 && age <= packageLocks.reuseMs)) continue;
    const local = path.join(base, v.name, safeName(z.name)!);
    const st = await stat(local).catch(() => null);
    if (!st?.isFile() || st.size !== meta.size) continue;
    if ((await sha256File(local)) !== meta.hash) continue;
    return { local, size: meta.size, hash: meta.hash };
  }
  return null;
}

/** The feed's own kept copy of a shared one (files.ts's layout): a hard link, or a copy where links don't work. */
async function feedCopy(shared: string, feedId: string, date: string, hash: string, name: string): Promise<string> {
  const folder = path.join(filesDir(), feedId, date, hash);
  const file = path.join(folder, name);
  if ((await stat(file).catch(() => null))?.isFile()) return file;
  await mkdir(folder, { recursive: true });
  const part = path.join(folder, `.${Bun.randomUUIDv7()}.part`);
  try {
    await link(shared, part).catch(() => copyFile(shared, part));
    await rename(part, file);
  } catch (e) {
    await rm(part, { force: true }).catch(() => {});
    throw e;
  }
  return file;
}

/**
 * The date's zip for feed `feedId`, read through `srv` (the feed's own open connection to `server`): the shared copy of
 * the last hour when it is the same zip, else downloaded and recorded for the other feeds; then linked into the feed's own kept
 * files. A dry run takes a valid shared copy as it is, else downloads into a folder of its own that `drop` removes (it
 * keeps nothing). `reused`: no download was needed.
 */
export async function keepPackage(srv: FileServer, server: ServerOptions, z: RemoteZip, feedId: string, date: string, dry: boolean, stop?: ServerStop, now = Date.now()): Promise<Kept & { reused: boolean }> {
  const name = safeName(z.name);
  if (!name) throw new Error("unsafe file name");
  // the host key the server showed on this connection (pinned: the same as the saved one)
  const key = packageKey({ ...server, hostKey: srv.hostKey ?? server.hostKey }, z.path, date);
  const base = path.join(filesDir(), PACKAGES, date, key);
  return withPackageLock(key, async () => {
    const hit = await sharedCopy(base, z, now);
    if (hit) return { ...hit, local: dry ? hit.local : await feedCopy(hit.local, feedId, date, hit.hash, name), drop: async () => {}, reused: true };
    if (dry) return { ...(await download(srv, z.path, z.name, feedId, date, true)), reused: false };
    const got = await downloadInto(srv, z.path, z.name, base);
    const meta: Meta = { name: z.name, remoteSize: z.size, remoteMtime: z.mtime?.toISOString() ?? null, downloadedAt: new Date(now).toISOString(), size: got.size, hash: got.hash };
    const tmp = path.join(base, got.hash, `.${Bun.randomUUIDv7()}.meta`);
    await writeFile(tmp, JSON.stringify(meta));
    await rename(tmp, path.join(base, got.hash, META));
    return { ...got, local: await feedCopy(got.local, feedId, date, got.hash, name), drop: async () => {}, reused: false };
  }, stop);
}

// ---- The members a feed reads

/** The feed's members among a zip's: those whose name fits the pattern resolved for the date (by name), and why they can't be read as set. */
export function pickMembers(members: readonly ZipMember[], pkg: Pick<ImportFilePackage, "member" | "take">, date: string, zip: string): { pattern: string; picked: ZipMember[]; problem: string | null } {
  const pattern = resolveMember(pkg.member, date);
  const picked = members.filter((m) => nameMatches(pattern, m.name)).sort((a, b) => (a.name < b.name ? -1 : 1));
  const names = (list: readonly ZipMember[]) => `${list.slice(0, 5).map((m) => shownName(m.name)).join(", ")}${list.length > 5 ? ", …" : ""}`;
  if (!picked.length) return { pattern, picked, problem: `No member of ${zip} matches ${pattern}${members.length ? ` (it holds ${names(members)})` : " (it holds no file)"}. Check the member pattern under File.` };
  if (pkg.take === "one" && picked.length > 1) return { pattern, picked, problem: `${picked.length} members of ${zip} match ${pattern} (${names(picked)}), and the feed takes one. Make the member pattern match one, or take every matching member.` };
  const nested = picked.find((m) => isZipName(m.name));
  if (nested) return { pattern, picked, problem: `The member ${shownName(nested.name)} of ${zip} is itself a zip: a zip inside a zip isn't read. Ask the sender for the files in one zip.` };
  return { pattern, picked, problem: null };
}

/** A zip's members for a screen: matching ones first, then by name, at most FILE_LIST_MAX. */
export function zipDto(file: ImportZipDto["file"], members: readonly ZipMember[], pick: { pattern: string; picked: readonly ZipMember[]; problem: string | null } | null, member: string | null = null): ImportZipDto {
  const on = new Set(pick?.picked.map((m) => m.name));
  const all = [...members].sort((a, b) => Number(on.has(b.name)) - Number(on.has(a.name)) || (a.name < b.name ? -1 : 1));
  const dto = (m: ZipMember): ImportZipMemberDto => ({
    name: m.name, size: m.size, packed: m.packed, modifiedAt: m.modifiedAt, encryption: m.encryption, matches: on.has(m.name),
    problem: isZipName(m.name) ? "is itself a zip: a zip inside a zip isn't read" : m.problem,
  });
  return { file, pattern: pick?.pattern ?? null, members: all.slice(0, FILE_LIST_MAX).map(dto), total: members.length, truncated: members.length > FILE_LIST_MAX, problem: pick?.problem ?? null, member };
}

/** A date's members as read: their rows (one card each, in name order), what each gave, and why the date can't load (nothing partly loaded). */
export type PackageRead = {
  /** The members the feed takes (their names whether or not they were read: the history row names them). */
  names: string[];
  cards: CardRead[];
  members: ImportZipReadMemberDto[];
  /** Lines the format couldn't read, over every member (a failed member's included). */
  bad: number;
  unreadable: string | null;
  totals: ImportReportTotalsResult | null;
  reportDate: string | null;
  /** A preview's read stopped at its row cap or its bytes, or left members out (not a failure there). */
  capped: boolean;
  /** Members a preview left out (it reads the first few only). */
  more: number;
};

/** The first `max` bytes of a stream, cut after its last whole line there (the rest never read: the member's inflater stops). */
async function* headOf(bytes: AsyncIterable<Uint8Array>, max: number): AsyncGenerator<Uint8Array> {
  let n = 0;
  for await (const c of bytes) {
    if (n + c.length > max) {
      const part = c.subarray(0, max - n);
      yield part.subarray(0, part.lastIndexOf(10) + 1);
      return;
    }
    n += c.length;
    yield c;
  }
}

/** The totals of several members' reports as one result: their sections added up, the first mismatch named. */
function totalsOf(list: readonly { member: string; totals: ImportReportTotalsResult }[]): ImportReportTotalsResult | null {
  if (!list.length) return null;
  if (list.length === 1) return list[0]!.totals;
  const sum = (k: "checked" | "matched" | "skipped") => list.reduce((n, x) => n + x.totals[k], 0);
  const bad = list.find((x) => x.totals.mismatch);
  const first = list[0]!.totals;
  return {
    match: first.match, scope: first.scope, checked: sum("checked"), matched: sum("matched"), skipped: sum("skipped"),
    mismatch: bad ? { ...bad.totals.mismatch!, message: `${bad.member}: ${bad.totals.mismatch!.message}` } : null,
    message: `${list.length} members, each checked against its own total: ${list.map((x) => `${x.member}: ${x.totals.message}`).join(" ")}`.slice(0, 2000),
  };
}

/**
 * The feed's members of the zip in `src` (its name `zip`), each read on its own with a fresh reader (no state carried
 * from one to the next) through `read`, checked against its own totals; at most `cap` rows in all. Any member that
 * can't be read, doesn't read like the format or fails its totals fails the whole date (`unreadable`, said with the
 * member's name): the caller loads nothing then. `preview`: only its first `members` members and each one's first `bytes`
 * (a report's checks then read what they got), and past `cap` rows it stops: said as `capped` and `more`, not failures.
 */
export async function readPackage(src: ZipSource, zip: string, pkg: ImportFilePackage, read: ImportFileRead, date: string, password: string | null, cap: number,
  o: { preview?: { members: number; bytes: number } } = {}): Promise<PackageRead> {
  const out: PackageRead = { names: [], cards: [], members: [], bad: 0, unreadable: null, totals: null, reportDate: null, capped: false, more: 0 };
  const limits = zipLimits();
  let members: ZipMember[];
  try {
    members = await readZipDirectory(src, limits);
  } catch (e) {
    if (!(e instanceof ZipError)) throw e;
    out.unreadable = `${zip}: ${e.message} Nothing was loaded.`;
    return out;
  }
  const pick = pickMembers(members, pkg, date, zip);
  out.names = pick.picked.map((m) => m.name);
  if (pick.problem) { out.unreadable = `${pick.problem} Nothing was loaded.`; return out; }
  const budget = { left: limits.totalBytes };
  const totals: { member: string; totals: ImportReportTotalsResult }[] = [];
  let rows = 0;
  const reading = o.preview ? pick.picked.slice(0, o.preview.members) : pick.picked;
  out.more = pick.picked.length - reading.length;
  if (out.more) out.capped = true;
  for (const m of reading) {
    let r: Awaited<ReturnType<typeof readFileRows>>;
    const partial = !!o.preview && m.size > o.preview.bytes;
    if (partial) out.capped = true;
    try {
      const bytes = memberBytes(src, m, { password, limits, budget });
      r = await readFileRows(o.preview ? headOf(bytes, o.preview.bytes) : bytes, read, cap - rows, partial);
    } catch (e) {
      if (!(e instanceof ZipError)) throw e;
      out.unreadable = `${e.message} Nothing was loaded.`;
      return out;
    }
    rows += r.rows.length;
    out.bad += r.bad?.count ?? 0;
    out.cards.push({ id: "file", name: m.name, columns: r.columns, rows: r.rows, capped: false, reportDate: r.report?.reportDate ?? null });
    out.members.push({ name: m.name, size: m.size, rows: r.rows.length, totals: r.report?.totals?.message ?? null });
    if (r.report?.totals) totals.push({ member: m.name, totals: r.report.totals });
    out.reportDate ??= r.report?.reportDate ?? null;
    // a preview stops at its row cap: what it read is shown, the rest isn't
    if (r.capped && o.preview) { out.capped = true; break; }
    const why = r.capped ? tooManyRowsMessage() : r.bad ? unreadableMessage(r.bad) : r.report ? reportProblemMessage(r.report) : null;
    if (why) {
      out.totals = totalsOf(totals);
      out.unreadable = pick.picked.length > 1 || r.capped ? `${r.capped ? "" : `The member ${shownName(m.name)}: `}${why}` : why;
      return out;
    }
  }
  out.totals = totalsOf(totals);
  return out;
}
