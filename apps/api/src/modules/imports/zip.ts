// A zip package's reader (spec 2026-12-01 §6, stage 3): its central directory (ZIP64 included) and one member's bytes as a
// stream, with Node's zlib and crypto only, no zip library and nothing extracted: the zip is read where it lies (the kept
// file of a run, a temporary copy of a detect, a sample's bytes) by offset, and member names are only ever names (they
// never reach the file system). Members may be stored or deflated, plain or password-protected: ZipCrypto (legacy) and
// WinZip AES-128/192/256 (AE-1, AE-2: PBKDF2-HMAC-SHA1, AES in counter mode with a little-endian counter, an HMAC-SHA1
// authentication code and the two-byte password verifier).
// Safety: at most `members` entries and a bounded central directory; members whose bytes overlap (a zip bomb reusing one
// deflate stream) or lie past the directory refused; a name with a control character or one that would step out of a
// folder refused, as are duplicate names (letter case ignored, as the member pattern ignores it); directory entries
// skipped. While a member streams: past its declared size (a lying header), past the per-member or the total budget, or
// past `ratio` times its compressed bytes (after its first megabyte) it stops as a zip bomb; a member that starts like a
// zip is a nested zip, refused. At its end its size, its CRC-32 (AE-2 stores none) and an AES member's authentication code
// are checked: a member that fails them never counts as read.
import { createCipheriv, createHmac, pbkdf2Sync, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { crc32, createInflateRaw } from "node:zlib";
import { ZIP_MEMBER_NAME_MAX } from "@starterkit/shared/import-files";

/** Bytes read by offset: a local file, or bytes in memory. */
export type ZipSource = {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
  stream(offset: number, length: number): AsyncIterable<Uint8Array>;
};

/** A local file read by offset (Bun.file slices: nothing loaded whole). */
export function fileSource(path: string): ZipSource {
  const f = Bun.file(path);
  return {
    size: f.size,
    read: async (o, n) => new Uint8Array(await f.slice(o, o + n).arrayBuffer()),
    stream: (o, n) => chunked(f.slice(o, o + n).stream()),
  };
}
async function* chunked(s: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  for await (const c of s) yield c;
}

/** Bytes in memory (a sample picked on the computer). */
export function bytesSource(b: Uint8Array): ZipSource {
  return {
    size: b.length,
    read: async (o, n) => b.subarray(o, Math.min(b.length, o + n)),
    stream: async function* (o, n) {
      for (let i = o; i < Math.min(b.length, o + n); i += 64 * 1024) yield b.subarray(i, Math.min(o + n, i + 64 * 1024));
    },
  };
}

export type ZipErrorKind = "not_zip" | "damaged" | "unsupported" | "password" | "wrong_password" | "too_large" | "bomb" | "nested" | "duplicate" | "unsafe_name" | "too_many" | "io";
/** Why a zip or a member can't be read: a kind and one sentence (a member's name in it, never its bytes). */
export class ZipError extends Error {
  constructor(readonly kind: ZipErrorKind, message: string) {
    super(message);
    this.name = "ZipError";
  }
}

/** A local file system error (the zip's copy gone or unreadable), as opposed to the zip's own bytes. */
const isIo = (e: unknown): boolean => typeof (e as { syscall?: unknown }).syscall === "string" || /^E[A-Z]+$/.test(String((e as { code?: unknown }).code ?? ""));
const ioError = () => new ZipError("io", "The kept copy of the zip couldn't be read: it may have been removed. Run the date again to download it.");
/** `op`, its file system errors said as one (never the path), a ZipError as it is. */
async function io<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (e) {
    if (e instanceof ZipError) throw e;
    if (isIo(e)) throw ioError();
    throw e;
  }
}

/** What a zip may hold and a read may produce. */
export type ZipLimits = { members: number; memberBytes: number; totalBytes: number; ratio: number };
/** Bytes a member may produce before the ratio applies (a small file compresses well without being a bomb). */
const RATIO_GRACE = 1024 * 1024;
/** The largest central directory read (a thousand entries with the longest names and extras fit well under it). */
const DIRECTORY_MAX = 16 * 1024 * 1024;

export type ZipMember = {
  name: string;
  /** Bytes once uncompressed (the central directory's), and in the zip. */
  size: number;
  packed: number;
  crc: number;
  /** The compression of its data: 0 stored, 8 deflate (an AES member's actual method). */
  method: number;
  encryption: "none" | "zipcrypto" | "aes";
  aes: { strength: 1 | 2 | 3; vendor: 1 | 2 } | null;
  /** General purpose flags (bit 3: sizes in a data descriptor; the ZipCrypto check byte is then the time's). */
  flags: number;
  dosTime: number;
  modifiedAt: string | null;
  /** Where its local header is, and its data. */
  offset: number;
  dataStart: number;
  /** Why it can't be read (a method not supported), else null: listed, refused only when picked. */
  problem: string | null;
};

const u16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;
function u64(b: Uint8Array, o: number): number {
  const v = u32(b, o) + u32(b, o + 4) * 2 ** 32;
  if (!Number.isSafeInteger(v)) throw new ZipError("damaged", "The zip names a size or an offset too large to be real: it is damaged.");
  return v;
}

/** Code page 437, the zip names' encoding when bit 11 (UTF-8) isn't set: its upper half. */
const CP437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";
function nameOf(b: Uint8Array, utf8: boolean): string {
  if (utf8) return new TextDecoder("utf-8").decode(b);
  let s = "";
  for (const c of b) s += c < 128 ? String.fromCharCode(c) : CP437[c - 128];
  return s;
}

/** A member's name as a message may quote it: control characters shown as `?`, at most 120 characters. */
export const shownName = (n: string): string => {
  const s = n.replace(/[\u0000-\u001f\u007f]/g, "?");
  return s.length > 120 ? `${s.slice(0, 117)}…` : s;
};

/** Why a name can't be a member's: a control character, or a path out of the zip's own folder. */
function unsafeName(n: string): boolean {
  if (/[\u0000-\u001f\u007f]/.test(n)) return true;
  if (/^[/\\]/.test(n) || /^[A-Za-z]:/.test(n)) return true;
  return n.split(/[/\\]/).some((s) => s === "..");
}

/** A DOS date and time as the zip stores them (no time zone), or null when the zip leaves them empty or invalid. */
function dosDate(date: number, time: number): string | null {
  const y = 1980 + (date >> 9), mo = (date >> 5) & 15, d = date & 31, h = time >> 11, mi = (time >> 5) & 63, s = (time & 31) * 2;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${y}-${p(mo)}-${p(d)}T${p(h)}:${p(mi)}:${p(s)}`;
}

/** Where the central directory is and how many entries it has (the end record, its ZIP64 form when the zip has one). */
async function endOfDirectory(src: ZipSource): Promise<{ count: number; size: number; offset: number; end: number }> {
  if (src.size < 22) throw new ZipError("not_zip", "The file isn't a zip: it has no end of central directory.");
  const from = Math.max(0, src.size - 22 - 65_535);
  const tail = await src.read(from, src.size - from);
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) !== 0x06054b50) continue;
    // the record's comment must run to the file's end (a signature inside a comment isn't the record)
    if (i + 22 + u16(tail, i + 20) !== tail.length) continue;
    let count = u16(tail, i + 10), size = u32(tail, i + 12), offset = u32(tail, i + 16);
    const disk = u16(tail, i + 4), cdDisk = u16(tail, i + 6);
    const at = from + i;
    const zip64 = count === 0xffff || size === 0xffffffff || offset === 0xffffffff;
    if (at >= 20) {
      const loc = await src.read(at - 20, 20);
      if (u32(loc, 0) === 0x07064b50) {
        const rec = u64(loc, 8);
        const r = await src.read(rec, 56);
        if (r.length < 56 || u32(r, 0) !== 0x06064b50) throw new ZipError("damaged", "The zip's ZIP64 end record is missing: the file is damaged.");
        if (u32(r, 16) !== 0 || u32(r, 20) !== 0) throw new ZipError("unsupported", "The zip is split over several files (a multi-volume zip): only a zip in one file is read.");
        count = u64(r, 32); size = u64(r, 40); offset = u64(r, 48);
        return { count, size, offset, end: rec };
      }
    }
    if (zip64) throw new ZipError("damaged", "The zip's ZIP64 end record is missing: the file is damaged.");
    if (disk !== 0 || cdDisk !== 0) throw new ZipError("unsupported", "The zip is split over several files (a multi-volume zip): only a zip in one file is read.");
    return { count, size, offset, end: at };
  }
  throw new ZipError("not_zip", "The file isn't a zip: it has no end of central directory.");
}

/**
 * The zip's members, in the central directory's order, directory entries left out. Refused (ZipError): not a zip, a
 * damaged or multi-volume one, more than `limits.members` entries, a name unsafe or seen twice, members whose bytes
 * overlap or run past the directory.
 */
export async function readZipDirectory(src: ZipSource, limits: Pick<ZipLimits, "members">): Promise<ZipMember[]> {
  return io(() => directory(src, limits));
}

async function directory(src: ZipSource, limits: Pick<ZipLimits, "members">): Promise<ZipMember[]> {
  const e = await endOfDirectory(src);
  if (e.count > limits.members) throw new ZipError("too_many", `The zip lists ${e.count.toLocaleString("en-US")} entries, over the ${limits.members.toLocaleString("en-US")} a package may hold.`);
  if (e.size > DIRECTORY_MAX) throw new ZipError("damaged", "The zip's central directory is too large to be real: the file is damaged.");
  // a zip with bytes before it (a self-extracting stub) has every offset shifted by them
  let shift = 0;
  if (e.offset + e.size !== e.end && e.end - e.size >= 0) shift = e.end - e.size - e.offset;
  // a directory that would start before the file or end past its end record is no zip's
  if (shift < 0) throw new ZipError("damaged", "The zip's central directory doesn't sit where its end record says: the zip is damaged.");
  const cdAt = e.offset + shift;
  if (cdAt < 0 || cdAt + e.size > src.size) throw new ZipError("damaged", "The zip's central directory lies outside the file: it is damaged.");
  const cd = await src.read(cdAt, e.size);
  const out: ZipMember[] = [];
  const seen = new Set<string>();
  let p = 0;
  for (let k = 0; k < e.count; k++) {
    if (p + 46 > cd.length || u32(cd, p) !== 0x02014b50) throw new ZipError("damaged", "The zip's central directory is damaged.");
    const flags = u16(cd, p + 8);
    const rawMethod = u16(cd, p + 10);
    let method = rawMethod;
    const time = u16(cd, p + 12), date = u16(cd, p + 14), crc = u32(cd, p + 16);
    let packed = u32(cd, p + 20), size = u32(cd, p + 24);
    const nl = u16(cd, p + 28), xl = u16(cd, p + 30), cl = u16(cd, p + 32);
    let disk = u16(cd, p + 34);
    let offset = u32(cd, p + 42);
    if (p + 46 + nl + xl + cl > cd.length) throw new ZipError("damaged", "The zip's central directory is damaged.");
    const name = nameOf(cd.subarray(p + 46, p + 46 + nl), (flags & 0x800) !== 0);
    let aesField: (NonNullable<ZipMember["aes"]> & { method: number }) | null = null;
    for (let x = p + 46 + nl, end = x + xl; x + 4 <= end;) {
      const id = u16(cd, x), n = u16(cd, x + 2);
      const body = cd.subarray(x + 4, Math.min(end, x + 4 + n));
      if (id === 0x0001) {
        let q = 0;
        if (size === 0xffffffff) { size = u64(body, q); q += 8; }
        if (packed === 0xffffffff) { packed = u64(body, q); q += 8; }
        if (offset === 0xffffffff) { offset = u64(body, q); q += 8; }
        if (disk === 0xffff) disk = u32(body, q);
      } else if (id === 0x9901 && body.length >= 7 && body[2] === 0x41 && body[3] === 0x45) {
        const vendor = u16(body, 0), strength = body[4]!;
        if ((vendor === 1 || vendor === 2) && strength >= 1 && strength <= 3) aesField = { vendor, strength: strength as 1 | 2 | 3, method: u16(body, 5) };
      }
      x += 4 + n;
    }
    p += 46 + nl + xl + cl;
    if (disk !== 0) throw new ZipError("unsupported", "The zip is split over several files (a multi-volume zip): only a zip in one file is read.");
    if (name.length > ZIP_MEMBER_NAME_MAX) throw new ZipError("unsafe_name", `The zip names a member of ${name.length.toLocaleString("en-US")} characters (${JSON.stringify(shownName(name))}), over the ${ZIP_MEMBER_NAME_MAX.toLocaleString("en-US")} a member's name may have: the zip was refused.`);
    if (unsafeName(name)) throw new ZipError("unsafe_name", `The zip names a member ${JSON.stringify(shownName(name))}, which would step out of its folder or holds a control character: a package never does, so the zip was refused.`);
    if (name.endsWith("/") || name.endsWith("\\")) continue; // a folder
    const key = name.toLowerCase();
    if (seen.has(key)) throw new ZipError("duplicate", `The zip lists the member ${JSON.stringify(shownName(name))} twice: which one is meant can't be told, so the zip was refused.`);
    seen.add(key);
    const encrypted = (flags & 1) !== 0;
    // AES only by the encryption flag, method 99 and a valid AES field: an unencrypted member keeps its own method (and its CRC check)
    const encryption: ZipMember["encryption"] = !encrypted ? "none" : rawMethod === 99 ? "aes" : "zipcrypto";
    const aes: ZipMember["aes"] = encryption === "aes" && aesField ? { vendor: aesField.vendor, strength: aesField.strength } : null;
    if (aes) method = aesField!.method;
    let problem: string | null = null;
    if (encrypted && (flags & 0x40 || flags & 0x2000)) problem = "uses PKWARE strong encryption, which isn't supported (ZipCrypto and WinZip AES are)";
    else if (encryption === "aes" && !aes) problem = "is AES-encrypted without a valid AES header: the zip is damaged";
    else if (method !== 0 && method !== 8) problem = `is compressed with method ${method}, which isn't supported (stored and deflate are)`;
    out.push({ name, size, packed, crc, method, encryption, aes, flags, dosTime: time, modifiedAt: dosDate(date, time), offset: offset + shift, dataStart: 0, problem });
  }
  // each member's data after its local header; no two members' bytes may overlap, none may run into the directory
  for (const m of out) {
    if (m.offset < 0 || m.offset + 30 > cdAt) throw new ZipError("damaged", `The zip's member ${JSON.stringify(shownName(m.name))} lies outside the zip's data: the zip is damaged.`);
    const lh = await src.read(m.offset, 30);
    if (lh.length < 30 || u32(lh, 0) !== 0x04034b50) throw new ZipError("damaged", `The zip's member ${JSON.stringify(shownName(m.name))} has no local header where the directory says: the zip is damaged.`);
    m.dataStart = m.offset + 30 + u16(lh, 26) + u16(lh, 28);
    if (m.dataStart + m.packed > cdAt) throw new ZipError("damaged", `The zip's member ${JSON.stringify(shownName(m.name))} runs past the zip's directory: the zip is damaged.`);
  }
  const byOffset = [...out].sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < byOffset.length; i++) {
    if (byOffset[i]!.offset < byOffset[i - 1]!.dataStart + byOffset[i - 1]!.packed) {
      throw new ZipError("bomb", "The zip's members share their bytes (overlapping members, a zip bomb's trick): the zip was refused.");
    }
  }
  return out;
}

// ---- Decryption

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** ZipCrypto (PKWARE traditional encryption): its three keys, updated with every plain byte. */
class ZipCryptoKeys {
  private k0 = 0x12345678;
  private k1 = 0x23456789;
  private k2 = 0x34567890;
  constructor(password: Uint8Array) {
    for (const c of password) this.update(c);
  }
  private update(c: number): void {
    this.k0 = (CRC_TABLE[(this.k0 ^ c) & 0xff]! ^ (this.k0 >>> 8)) >>> 0;
    this.k1 = (Math.imul((this.k1 + (this.k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    this.k2 = (CRC_TABLE[(this.k2 ^ (this.k1 >>> 24)) & 0xff]! ^ (this.k2 >>> 8)) >>> 0;
  }
  /** Decrypts `b` in place. */
  decrypt(b: Uint8Array): Uint8Array {
    for (let i = 0; i < b.length; i++) {
      const t = (this.k2 | 2) & 0xffff;
      const c = b[i]! ^ ((Math.imul(t, t ^ 1) >>> 8) & 0xff);
      b[i] = c;
      this.update(c);
    }
    return b;
  }
}

/** WinZip AES in counter mode: a 16-byte little-endian counter from 1, its keystream from AES-ECB over the counter blocks. */
class AesCtr {
  private readonly ecb;
  /** The counter as a 64-bit little-endian pair (low, high): a member never needs more than 2^64 blocks. */
  private lo = 1;
  private hi = 0;
  private rest = new Uint8Array(0);
  constructor(key: Uint8Array) {
    this.ecb = createCipheriv(`aes-${key.length * 8}-ecb`, key, null);
    this.ecb.setAutoPadding(false);
  }
  /** XORs `b` with the keystream, in place. */
  apply(b: Uint8Array): Uint8Array {
    let i = 0;
    for (; i < b.length && i < this.rest.length; i++) b[i]! ^= this.rest[i]!;
    this.rest = this.rest.subarray(i);
    if (i === b.length) return b;
    const blocks = Math.ceil((b.length - i) / 16);
    const ctr = Buffer.alloc(blocks * 16);
    for (let k = 0; k < blocks; k++) {
      ctr.writeUInt32LE(this.lo, k * 16);
      ctr.writeUInt32LE(this.hi, k * 16 + 4);
      if (this.lo === 0xffffffff) { this.lo = 0; this.hi = (this.hi + 1) >>> 0; } else this.lo += 1;
    }
    const ks = this.ecb.update(ctr);
    let j = 0;
    for (; i < b.length; i++, j++) b[i]! ^= ks[j]!;
    this.rest = ks.subarray(j);
    return b;
  }
}

/** An AES member's salt length by its strength (128, 192, 256 bits). */
const SALT = { 1: 8, 2: 12, 3: 16 } as const;
const KEY = { 1: 16, 2: 24, 3: 32 } as const;

const wrongPassword = (m: ZipMember) => new ZipError("wrong_password", `The zip's password is wrong: it doesn't open the member ${JSON.stringify(shownName(m.name))}. Enter the right one under File (The file is a zip).`);

/** A member's raw (still compressed) bytes, decrypted when it is encrypted; `atEnd` checks an AES member's authentication code. */
async function rawBytes(src: ZipSource, m: ZipMember, password: string | null): Promise<{ bytes: AsyncIterable<Uint8Array>; atEnd: () => Promise<void> }> {
  if (m.encryption === "none") return { bytes: src.stream(m.dataStart, m.packed), atEnd: async () => {} };
  if (!password) throw new ZipError("password", `The zip's member ${JSON.stringify(shownName(m.name))} is password-protected. Say the zip has a password and enter it under File (The file is a zip).`);
  const pw = new TextEncoder().encode(password);
  if (m.encryption === "zipcrypto") {
    if (m.packed < 12) throw new ZipError("damaged", `The zip's member ${JSON.stringify(shownName(m.name))} is shorter than its encryption header: the zip is damaged.`);
    const keys = new ZipCryptoKeys(pw);
    const head = keys.decrypt(new Uint8Array(await src.read(m.dataStart, 12)));
    const check = m.flags & 8 ? (m.dosTime >>> 8) & 0xff : m.crc >>> 24;
    if (head[11] !== check) throw wrongPassword(m);
    const bytes = (async function* () {
      for await (const c of src.stream(m.dataStart + 12, m.packed - 12)) yield keys.decrypt(new Uint8Array(c));
    })();
    return { bytes, atEnd: async () => {} };
  }
  const a = m.aes!;
  const salt = SALT[a.strength], keyLen = KEY[a.strength];
  const body = m.packed - salt - 2 - 10;
  if (body < 0) throw new ZipError("damaged", `The zip's member ${JSON.stringify(shownName(m.name))} is shorter than its AES header: the zip is damaged.`);
  const head = await src.read(m.dataStart, salt + 2);
  const derived = pbkdf2Sync(pw, head.subarray(0, salt), 1000, keyLen * 2 + 2, "sha1");
  if (derived[keyLen * 2] !== head[salt] || derived[keyLen * 2 + 1] !== head[salt + 1]) throw wrongPassword(m);
  const ctr = new AesCtr(derived.subarray(0, keyLen));
  const mac = createHmac("sha1", derived.subarray(keyLen, keyLen * 2));
  const start = m.dataStart + salt + 2;
  const bytes = (async function* () {
    for await (const c of src.stream(start, body)) {
      mac.update(c);
      yield ctr.apply(new Uint8Array(c));
    }
  })();
  const atEnd = async () => {
    const want = await src.read(start + body, 10);
    const got = mac.digest().subarray(0, 10);
    if (want.length !== 10 || !timingSafeEqual(got, want)) {
      throw new ZipError("damaged", `The zip's member ${JSON.stringify(shownName(m.name))} failed its integrity check (its AES authentication code): the zip is damaged, or it was changed.`);
    }
  };
  return { bytes, atEnd };
}

/** Raw deflate of `src`, as a stream of chunks (the inflater released when the reader stops). */
async function* inflated(src: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  const input = Readable.from(src);
  const inflater = createInflateRaw();
  input.on("error", (e) => inflater.destroy(e));
  input.pipe(inflater);
  try {
    for await (const c of inflater) yield c as Uint8Array;
  } finally {
    input.destroy();
    inflater.destroy();
  }
}

/** What reads of one date's members may still produce in all (shared by them, spent as they stream). */
export type ZipBudget = { left: number };

const MB = 1024 * 1024;
const mbText = (n: number) => `${Math.ceil(n / MB).toLocaleString("en-US")} MB`;
const startsLikeZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6) || (b[2] === 7 && b[3] === 8));

/**
 * One member's uncompressed bytes as a stream (decrypted with `password` when it is encrypted). Throws a ZipError when it
 * can't be read or goes past a limit (see the header); its size, CRC-32 and authentication code are checked once the
 * stream has been read to its end (a reader that stops early, a sample's, checks nothing it didn't read).
 */
export async function* memberBytes(src: ZipSource, m: ZipMember, o: { password: string | null; limits: ZipLimits; budget?: ZipBudget }): AsyncGenerator<Uint8Array> {
  const named = JSON.stringify(shownName(m.name));
  if (m.problem) throw new ZipError("unsupported", `The zip's member ${named} ${m.problem}.`);
  if (m.size > o.limits.memberBytes) throw new ZipError("too_large", `The zip's member ${named} is ${mbText(m.size)} once uncompressed, over the ${mbText(o.limits.memberBytes)} a member may be (IMPORT_FILE_MAX_MB).`);
  if (m.size > RATIO_GRACE && m.size > Math.max(m.packed, 1) * o.limits.ratio) {
    throw new ZipError("bomb", `The zip's member ${named} would grow ${Math.round(m.size / Math.max(m.packed, 1)).toLocaleString("en-US")} times once uncompressed, more than a real file does (a zip bomb): it wasn't read.`);
  }
  const raw = await io(() => rawBytes(src, m, o.password));
  const plain = m.method === 8 ? inflated(raw.bytes) : raw.bytes;
  let n = 0;
  let crc = 0;
  let head: Uint8Array | null = new Uint8Array(0);
  try {
    for await (const chunk of plain) {
      if (!chunk.length) continue;
      if (head) {
        head = Buffer.concat([head, chunk.subarray(0, 4 - head.length)]);
        if (head.length >= 4 || n + chunk.length >= m.size) {
          if (startsLikeZip(head)) throw new ZipError("nested", `The zip's member ${named} is itself a zip: a zip inside a zip isn't read. Ask the sender for the files in one zip.`);
          head = null;
        }
      }
      n += chunk.length;
      if (n > m.size) throw new ZipError("bomb", `The zip's member ${named} gives more bytes than its header says (${m.size.toLocaleString("en-US")}): the zip lies about its size, so it wasn't read.`);
      if (n > RATIO_GRACE && n > Math.max(m.packed, 1) * o.limits.ratio) throw new ZipError("bomb", `The zip's member ${named} grows more than ${o.limits.ratio} times once uncompressed (a zip bomb): it wasn't read.`);
      if (o.budget) {
        o.budget.left -= chunk.length;
        if (o.budget.left < 0) throw new ZipError("too_large", `The zip's members read for this date come to more than ${mbText(o.limits.totalBytes)} once uncompressed, over the limit for one date: nothing was loaded.`);
      }
      if (m.aes?.vendor !== 2) crc = crc32(chunk, crc);
      yield chunk;
    }
  } catch (e) {
    if (e instanceof ZipError) throw e;
    if (isIo(e)) throw ioError();
    // zlib's own errors: a deflate stream that doesn't decode
    // an AES member's password passed its verifier: what doesn't decompress was damaged or changed
    throw new ZipError(m.encryption === "zipcrypto" ? "wrong_password" : "damaged", m.encryption === "zipcrypto"
      ? `The zip's member ${named} doesn't decompress: its password is wrong, or the zip is damaged.`
      : `The zip's member ${named} doesn't decompress: the zip is damaged${m.encryption === "aes" ? ", or it was changed" : ""}.`);
  }
  if (head && head.length && startsLikeZip(head)) throw new ZipError("nested", `The zip's member ${named} is itself a zip: a zip inside a zip isn't read. Ask the sender for the files in one zip.`);
  if (n !== m.size) throw new ZipError("damaged", `The zip's member ${named} ends after ${n.toLocaleString("en-US")} of its ${m.size.toLocaleString("en-US")} bytes: the zip is damaged or cut short.`);
  await io(() => raw.atEnd());
  if (m.aes?.vendor !== 2 && (crc >>> 0) !== m.crc) {
    // only ZipCrypto's one-byte check lets a wrong password through to here; an AES member passed its verifier and code
    throw new ZipError(m.encryption === "zipcrypto" ? "wrong_password" : "damaged", m.encryption === "zipcrypto"
      ? `The zip's member ${named} fails its CRC check: its password is wrong, or the zip is damaged.`
      : `The zip's member ${named} fails its CRC check: the zip is damaged.`);
  }
}
