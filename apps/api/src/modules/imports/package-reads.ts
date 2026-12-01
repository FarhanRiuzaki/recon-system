// A zip package read for a screen (spec 2026-12-01 §6, stage 3): its members listed, one member sampled for detect, or
// every member a preview reads. The API's mount of IMPORT_FILES_DIR is read-only, so a zip that isn't kept yet is
// downloaded into a folder of its own under the API's temporary directory (bounded by IMPORT_FILE_MAX_MB and the
// route's deadline), read there by offset, and removed when the answer is built: nothing of it stays.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ApiError } from "../../kernel/errors";
import type { FileServer } from "./file-server";
import { fileMaxBytes, sha256File } from "./files";
import { zipLimits } from "./packages";
import { fileSource, memberBytes, shownName, ZipError, type ZipMember, type ZipSource } from "./zip";

/** `fn` on the server's zip at `remotePath`, downloaded into a temporary folder removed afterwards; `hash` = its SHA-256. */
export async function withServerZip<T>(srv: FileServer, remotePath: string, fn: (src: ZipSource, hash: () => Promise<string>) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), "recon-zip-"));
  try {
    const local = path.join(dir, "package.zip");
    await srv.download(remotePath, local, fileMaxBytes());
    return await fn(fileSource(local), () => sha256File(local));
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** A ZipError as the 400 a screen shows. */
export const zipBadRequest = (e: unknown): never => {
  if (e instanceof ZipError) throw new ApiError("bad_request", e.message);
  throw e;
};

/**
 * The member a detect reads: the one asked for by name (400 when the zip has none of that name), else the first one the
 * pattern picks, else the zip's first member that can be read.
 */
export function memberToRead(members: readonly ZipMember[], picked: readonly ZipMember[], wanted: string | undefined): ZipMember {
  if (wanted !== undefined) {
    const m = members.find((x) => x.name === wanted);
    if (!m) throw new ApiError("bad_request", `The zip has no member ${JSON.stringify(shownName(wanted))}: list its members again and pick one.`);
    return m;
  }
  const m = picked[0] ?? members.find((x) => !x.problem && !/\.zip$/i.test(x.name));
  if (!m) throw new ApiError("bad_request", "The zip holds no member that can be read.");
  return m;
}

/**
 * A member's sample: the whole member when it is at most `headMax` bytes (read to its end, its checks made), else its
 * first `headMax` bytes only (`complete` false; the inflater stops there, nothing past it is read).
 */
export async function memberSample(src: ZipSource, m: ZipMember, password: string | null, headMax: number): Promise<{ head: Uint8Array; complete: boolean }> {
  const head: Uint8Array[] = [];
  let n = 0;
  for await (const c of memberBytes(src, m, { password, limits: zipLimits() })) {
    if (n + c.length > headMax) {
      head.push(c.subarray(0, headMax - n));
      return { head: Buffer.concat(head), complete: false };
    }
    head.push(c);
    n += c.length;
  }
  return { head: Buffer.concat(head), complete: true };
}
