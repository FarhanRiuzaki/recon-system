// The files a file feed downloads, kept IMPORT_FILE_RETENTION_DAYS for audits and a re-read without the server (spec
// 2026-12-01 §5): IMPORT_FILES_DIR/<feed id>/<MIS date>/<sha256>/<the file's name on the server>, so every distinct
// version of a date stays side by side and identical bytes are kept once. Written by the worker only (the API's mount is
// read-only); the worker removes them past the retention (purgeImportFiles). A server's file name reaches the file
// system only after `safeName` (no folder part, no dot name, no control character).
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, rmdir, stat } from "node:fs/promises";
import path from "node:path";
import { loadImportFilesConfig } from "../../kernel/config";
import type { FileServer } from "./file-server";

/** The folder every kept file is under. */
export const filesDir = (): string => loadImportFilesConfig(process.env).IMPORT_FILES_DIR;

/** The most rows a file feed's date reads (IMPORT_FILE_MAX_ROWS). */
export const fileMaxRows = (): number => loadImportFilesConfig(process.env).IMPORT_FILE_MAX_ROWS;
/** Why a file with more rows than IMPORT_FILE_MAX_ROWS isn't loaded (read until the limit passed, nothing loaded). */
export const tooManyRowsMessage = (): string =>
  `The file has more than ${fileMaxRows().toLocaleString("en-US")} rows, over the limit for one date (IMPORT_FILE_MAX_ROWS), so nothing was loaded. Ask for the limit to be raised with the worker's memory, or for the file to be split.`;

/** The largest file a feed downloads (IMPORT_FILE_MAX_MB), in bytes. */
export const fileMaxBytes = (): number => loadImportFilesConfig(process.env).IMPORT_FILE_MAX_MB * 1024 * 1024;
/** Why a file over the limit isn't loaded (`size` known, or past the limit while it was read). */
export function tooLargeMessage(size: number | null): string {
  const max = loadImportFilesConfig(process.env).IMPORT_FILE_MAX_MB;
  const mb = size === null ? null : Math.ceil(size / (1024 * 1024));
  return `The file is ${mb === null ? "more than" : `${mb} MB,`} ${mb === null ? `${max} MB,` : ""} over the ${max} MB limit for a feed's file, so it wasn't loaded. Ask for IMPORT_FILE_MAX_MB to be raised, or for the file to be split.`.replace("  ", " ");
}

/** A dry run's downloads, removed when its date is done. */
const DRY = ".dry";
/** The zip packages' shared downloads (packages.ts): .packages/<File date>/<package key>/<sha256>/<name>. */
export const PACKAGES = ".packages";

/** `name` as a local file name, or null when it could name another folder. */
export function safeName(name: string): string | null {
  if (!name || name.length > 255 || name === "." || name === ".." || /[/\\\u0000-\u001f]/.test(name)) return null;
  return name;
}

/** The SHA-256 (hex) of a local file, read as a stream. */
export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** A downloaded file: where it is now, its bytes and SHA-256; `drop` removes it (a dry run's). */
export type Kept = { local: string; size: number; hash: string; drop: () => Promise<void> };

/**
 * Downloads `remotePath` (named `name` on the server) for MIS date `date` of feed `feedId`: into a part file, hashed, then
 * moved to its version's folder. `dry`: into a folder of its own, removed by `drop`.
 */
export async function download(srv: FileServer, remotePath: string, name: string, feedId: string, date: string, dry: boolean): Promise<Kept> {
  const base = dry ? path.join(filesDir(), DRY, Bun.randomUUIDv7()) : path.join(filesDir(), feedId, date);
  try {
    const got = await downloadInto(srv, remotePath, name, base);
    return { ...got, drop: dry ? () => rm(base, { recursive: true, force: true }) : async () => {} };
  } catch (e) {
    if (dry) await rm(base, { recursive: true, force: true }).catch(() => {});
    throw e;
  }
}

/** Downloads `remotePath` into `base`: a part file, hashed, then moved to `base/<sha256>/<name>`. */
export async function downloadInto(srv: FileServer, remotePath: string, name: string, base: string): Promise<{ local: string; size: number; hash: string }> {
  const local = safeName(name);
  if (!local) throw new Error("unsafe file name");
  await mkdir(base, { recursive: true });
  const part = path.join(base, `.${Bun.randomUUIDv7()}.part`);
  try {
    const size = await srv.download(remotePath, part, fileMaxBytes());
    const hash = await sha256File(part);
    const folder = path.join(base, hash);
    await mkdir(folder, { recursive: true });
    const file = path.join(folder, local);
    await rename(part, file);
    return { local: file, size, hash };
  } catch (e) {
    await rm(part, { force: true }).catch(() => {});
    throw e;
  }
}

/** The kept copy of a version (its date, SHA-256 and name), or null when it isn't there (purged, or another server's). */
export async function keptCopy(feedId: string, date: string, hash: string, name: string): Promise<string | null> {
  const local = safeName(name);
  if (!local || !/^[0-9a-f]{64}$/.test(hash)) return null;
  const file = path.join(filesDir(), feedId, date, hash, local);
  return (await stat(file).catch(() => null))?.isFile() ? file : null;
}

const entries = async (dir: string) => readdir(dir, { withFileTypes: true }).catch(() => []);

/**
 * Removes kept files downloaded more than `days` ago (by their time on disk), the folders left empty and any dry run's
 * folder over a day old; a date folder touched in the last day is left alone (a run may be writing it); the files removed.
 */
export async function purgeKeptFiles(days: number, now = Date.now()): Promise<number> {
  const root = filesDir();
  const before = now - days * 86_400_000;
  let removed = 0;
  for (const feed of await entries(root)) {
    if (!feed.isDirectory()) continue;
    const feedDir = path.join(root, feed.name);
    if (feed.name === PACKAGES) {
      removed += await purgePackages(feedDir, before, now);
      continue;
    }
    if (feed.name === DRY) {
      for (const d of await entries(feedDir)) {
        const p = path.join(feedDir, d.name);
        if (((await stat(p).catch(() => null))?.mtimeMs ?? now) < now - 86_400_000) await rm(p, { recursive: true, force: true });
      }
      continue;
    }
    for (const date of await entries(feedDir)) {
      if (!date.isDirectory()) continue;
      const dateDir = path.join(feedDir, date.name);
      // a date folder touched in the last day may be a run's download under way: left for a later pass
      if (((await stat(dateDir).catch(() => null))?.mtimeMs ?? now) > now - 86_400_000) continue;
      for (const version of await entries(dateDir)) {
        if (!version.isDirectory()) {
          // a part file a stopped download left
          const p = path.join(dateDir, version.name);
          if (((await stat(p).catch(() => null))?.mtimeMs ?? now) < now - 86_400_000) await rm(p, { force: true });
          continue;
        }
        const vDir = path.join(dateDir, version.name);
        for (const f of await entries(vDir)) {
          const p = path.join(vDir, f.name);
          const st = await stat(p).catch(() => null);
          if (st?.isFile() && st.mtimeMs < before) { await rm(p, { force: true }); removed += 1; }
        }
        await rmdir(vDir).catch(() => {});
      }
      await rmdir(dateDir).catch(() => {});
    }
    await rmdir(feedDir).catch(() => {});
  }
  return removed;
}

/**
 * The shared package downloads past the retention: their files by time on disk (the version's meta file with them), the
 * folders left empty. A date, package or version folder touched in the last day is left alone: a run may be downloading
 * into it (an old date run again), and the purge takes no package lock.
 */
async function purgePackages(root: string, before: number, now: number): Promise<number> {
  let removed = 0;
  for (const date of await entries(root)) {
    if (!date.isDirectory()) continue;
    const dateDir = path.join(root, date.name);
    if (((await stat(dateDir).catch(() => null))?.mtimeMs ?? now) > now - 86_400_000) continue;
    for (const key of await entries(dateDir)) {
      if (!key.isDirectory()) continue;
      const keyDir = path.join(dateDir, key.name);
      const fresh = async (p: string) => ((await stat(p).catch(() => null))?.mtimeMs ?? now) > now - 86_400_000;
      if (await fresh(keyDir)) continue;
      for (const version of await entries(keyDir)) {
        const vDir = path.join(keyDir, version.name);
        if (version.isDirectory() && await fresh(vDir)) continue;
        if (!version.isDirectory()) {
          if (((await stat(vDir).catch(() => null))?.mtimeMs ?? now) < now - 86_400_000) await rm(vDir, { force: true });
          continue;
        }
        for (const f of await entries(vDir)) {
          const p = path.join(vDir, f.name);
          const st = await stat(p).catch(() => null);
          if (st?.isFile() && st.mtimeMs < before) { await rm(p, { force: true }); if (!f.name.startsWith(".")) removed += 1; }
        }
        await rmdir(vDir).catch(() => {});
      }
      await rmdir(keyDir).catch(() => {});
    }
    await rmdir(dateDir).catch(() => {});
  }
  return removed;
}
