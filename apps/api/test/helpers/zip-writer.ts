/**
 * Test-only zip archive writer for the import zip reader's tests: builds synthetic archives in memory (stored and
 * deflated entries, data descriptors, ZIP64 entries and end records, traditional PKWARE encryption, WinZip AES AE-1/AE-2,
 * self-extractor prefixes, lying sizes). Written from PKWARE APPNOTE 6.3.x and the WinZip AES spec, independently of the
 * reader it tests. Never imported by `src/`.
 */
import { createCipheriv, createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { deflateRawSync } from "node:zlib";

export type ZipEncrypt =
  | { kind: "zipcrypto"; password: string }
  | { kind: "aes"; password: string; strength?: 128 | 192 | 256 /* default 256 */; vendor?: 1 | 2 /* AE-1 or AE-2, default 2 */ };

export type ZipEntryIn = {
  name: string;
  /** String = UTF-8; default empty. */
  data?: Uint8Array | string;
  /** Default "deflate" (raw deflate). */
  method?: "store" | "deflate";
  /** Flag bit 3: crc and sizes 0 in the local header, real values in a signed data descriptor after the data. */
  descriptor?: boolean;
  /** 0xFFFFFFFF sizes (and central offset) with a 0x0001 ZIP64 extra field holding the real values. */
  zip64?: boolean;
  encrypt?: ZipEncrypt;
  /** DOS date/time from the getUTC* fields (default 2026-11-30 12:00:00). */
  modified?: Date;
  /** A lie: the uncompressed size written in both headers (and the descriptor); the crc stays the real one. */
  declaredSize?: number;
  /** A directory entry: name ends with "/", no data, stored. */
  directory?: boolean;
  /** Flag bit 11 (default: true when the name isn't pure ASCII). */
  utf8?: boolean;
};

export type ZipOptions = {
  /** ZIP64 end of central directory record + locator, then a classic record with 0xFFFF / 0xFFFFFFFF. */
  zip64?: boolean;
  /** Archive comment in the end record. */
  comment?: string;
  /** Bytes before the first local header (a self-extractor stub); offsets count from the start of the file. */
  prefix?: Uint8Array;
};

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_DESCRIPTOR = 0x08074b50;
const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_LOCATOR64 = 0x07064b50;
const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
const MADE_BY = 0x031e; // Unix, spec 3.0
const DEFAULT_MODIFIED = new Date(Date.UTC(2026, 10, 30, 12, 0, 0));

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crcByte(crc: number, b: number): number {
  return ((CRC_TABLE[(crc ^ b) & 0xff] ?? 0) ^ (crc >>> 8)) >>> 0;
}

/** CRC-32 of bytes (zip's polynomial), exported for tests. */
export function crc32(b: Uint8Array): number {
  let c = MAX32;
  for (const byte of b) c = crcByte(c, byte);
  return (c ^ MAX32) >>> 0;
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

/** Little-endian byte builder. */
class Bytes {
  private parts: number[] = [];
  u8(v: number): this {
    this.parts.push(v & 0xff);
    return this;
  }
  u16(v: number): this {
    return this.u8(v).u8(v >>> 8);
  }
  u32(v: number): this {
    return this.u16(v & MAX16).u16((v >>> 16) & MAX16);
  }
  u64(v: number): this {
    return this.u32(v % 0x100000000).u32(Math.floor(v / 0x100000000));
  }
  bytes(b: Uint8Array): this {
    for (const byte of b) this.parts.push(byte);
    return this;
  }
  done(): Uint8Array {
    return Uint8Array.from(this.parts);
  }
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >>> 1);
  const date = ((d.getUTCFullYear() - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  return { time: time & MAX16, date: date & MAX16 };
}

/** Traditional PKWARE encryption: 12-byte header (last byte = check byte) + data, both encrypted. */
function zipCrypto(password: string, check: number, data: Uint8Array): Uint8Array {
  let k0 = 0x12345678;
  let k1 = 0x23456789;
  let k2 = 0x34567890;
  const update = (c: number) => {
    k0 = crcByte(k0, c);
    k1 = (Math.imul((k1 + (k0 & 0xff)) >>> 0, 134775813) + 1) >>> 0;
    k2 = crcByte(k2, k1 >>> 24);
  };
  const streamByte = () => {
    const t = (k2 | 2) & MAX16;
    return ((t * (t ^ 1)) >>> 8) & 0xff;
  };
  for (const c of utf8(password)) update(c);
  const header = new Uint8Array(randomBytes(12));
  header[11] = check & 0xff;
  const plain = concat([header, data]);
  const out = new Uint8Array(plain.length);
  plain.forEach((p, i) => {
    out[i] = p ^ streamByte();
    update(p);
  });
  return out;
}

const AES_KEY_LEN = { 128: 16, 192: 24, 256: 32 } as const;
const AES_STRENGTH_CODE = { 128: 1, 192: 2, 256: 3 } as const;

/** WinZip AES: salt + 2-byte verifier + AES-CTR (little-endian counter from 1) ciphertext + 10-byte HMAC-SHA1. */
function winzipAes(password: string, strength: 128 | 192 | 256, data: Uint8Array): Uint8Array {
  const keyLen = AES_KEY_LEN[strength];
  const salt = new Uint8Array(randomBytes(keyLen / 2));
  const derived = pbkdf2Sync(utf8(password), salt, 1000, 2 * keyLen + 2, "sha1");
  const aesKey = derived.subarray(0, keyLen);
  const hmacKey = derived.subarray(keyLen, 2 * keyLen);
  const verifier = new Uint8Array(derived.subarray(2 * keyLen, 2 * keyLen + 2));
  const blocks = Math.ceil(data.length / 16);
  const counters = new Uint8Array(blocks * 16);
  for (let i = 0; i < blocks; i++) {
    let n = i + 1;
    for (let j = 0; j < 16 && n > 0; j++) {
      counters[i * 16 + j] = n & 0xff;
      n = Math.floor(n / 256);
    }
  }
  const ecb = createCipheriv(`aes-${strength}-ecb`, aesKey, null);
  ecb.setAutoPadding(false);
  const stream = concat([new Uint8Array(ecb.update(counters)), new Uint8Array(ecb.final())]);
  const cipher = new Uint8Array(data.length);
  data.forEach((p, i) => {
    cipher[i] = p ^ (stream[i] ?? 0);
  });
  const mac = new Uint8Array(createHmac("sha1", hmacKey).update(cipher).digest().subarray(0, 10));
  return concat([salt, verifier, cipher, mac]);
}

type Built = { local: Uint8Array; central: Uint8Array };

function buildEntry(e: ZipEntryIn, offset: number): Built {
  if (e.directory && !e.name.endsWith("/")) throw new Error(`zip-writer: directory name must end with "/": ${e.name}`);
  const raw = e.directory ? new Uint8Array(0) : typeof e.data === "string" ? utf8(e.data) : (e.data ?? new Uint8Array(0));
  const nameBytes = utf8(e.name);
  const isAscii = nameBytes.every((b) => b < 0x80);
  const stored = e.directory || e.method === "store";
  const method = stored ? 0 : 8;
  const crc = crc32(raw);
  const compressed = stored ? raw : new Uint8Array(deflateRawSync(raw));
  const { time, date } = dosDateTime(e.modified ?? DEFAULT_MODIFIED);
  const descriptor = e.descriptor === true;
  const zip64 = e.zip64 === true;

  let flags = 0;
  if (descriptor) flags |= 0x0008;
  if (e.utf8 ?? !isAscii) flags |= 0x0800;

  let payload = compressed;
  let headerMethod = method;
  let headerCrc = crc;
  const extras: Uint8Array[] = [];
  let version = zip64 ? 45 : 20;
  if (e.encrypt?.kind === "zipcrypto") {
    flags |= 0x0001;
    const check = descriptor ? (time >>> 8) & 0xff : crc >>> 24;
    payload = zipCrypto(e.encrypt.password, check, compressed);
  } else if (e.encrypt?.kind === "aes") {
    flags |= 0x0001;
    const strength = e.encrypt.strength ?? 256;
    const vendor = e.encrypt.vendor ?? 2;
    payload = winzipAes(e.encrypt.password, strength, compressed);
    headerMethod = 99;
    if (vendor === 2) headerCrc = 0;
    version = 51;
    extras.push(new Bytes().u16(0x9901).u16(7).u16(vendor).u8(0x41).u8(0x45).u8(AES_STRENGTH_CODE[strength]).u16(method).done());
  }

  const usize = e.declaredSize ?? raw.length;
  const csize = payload.length;

  // Local header.
  const localExtras = [...extras];
  if (zip64) localExtras.unshift(new Bytes().u16(0x0001).u16(16).u64(descriptor ? 0 : usize).u64(descriptor ? 0 : csize).done());
  const localExtra = concat(localExtras);
  const local = new Bytes()
    .u32(SIG_LOCAL)
    .u16(version)
    .u16(flags)
    .u16(headerMethod)
    .u16(time)
    .u16(date)
    .u32(descriptor ? 0 : headerCrc)
    .u32(zip64 ? MAX32 : descriptor ? 0 : csize)
    .u32(zip64 ? MAX32 : descriptor ? 0 : usize)
    .u16(nameBytes.length)
    .u16(localExtra.length)
    .bytes(nameBytes)
    .bytes(localExtra)
    .bytes(payload);
  if (descriptor) {
    local.u32(SIG_DESCRIPTOR).u32(headerCrc);
    if (zip64) local.u64(csize).u64(usize);
    else local.u32(csize).u32(usize);
  }

  // Central header.
  const centralExtras = [...extras];
  if (zip64) centralExtras.unshift(new Bytes().u16(0x0001).u16(24).u64(usize).u64(csize).u64(offset).done());
  const centralExtra = concat(centralExtras);
  const external = e.directory ? ((0o40755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0;
  const central = new Bytes()
    .u32(SIG_CENTRAL)
    .u16(MADE_BY)
    .u16(version)
    .u16(flags)
    .u16(headerMethod)
    .u16(time)
    .u16(date)
    .u32(headerCrc)
    .u32(zip64 ? MAX32 : csize)
    .u32(zip64 ? MAX32 : usize)
    .u16(nameBytes.length)
    .u16(centralExtra.length)
    .u16(0) // comment length
    .u16(0) // disk number start
    .u16(0) // internal attributes
    .u32(external)
    .u32(zip64 ? MAX32 : offset)
    .bytes(nameBytes)
    .bytes(centralExtra);
  return { local: local.done(), central: central.done() };
}

export function buildZip(entries: ZipEntryIn[], o: ZipOptions = {}): Uint8Array {
  const chunks: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  if (o.prefix) {
    chunks.push(o.prefix);
    offset += o.prefix.length;
  }
  for (const e of entries) {
    const b = buildEntry(e, offset);
    chunks.push(b.local);
    centrals.push(b.central);
    offset += b.local.length;
  }
  const cdOffset = offset;
  const cd = concat(centrals);
  chunks.push(cd);
  const cdEnd = cdOffset + cd.length;
  const comment = utf8(o.comment ?? "");
  const n = entries.length;
  if (o.zip64) {
    chunks.push(
      new Bytes()
        .u32(SIG_EOCD64)
        .u64(44) // size of the rest of this record
        .u16(0x032d) // made by: Unix, spec 4.5
        .u16(45)
        .u32(0) // this disk
        .u32(0) // disk with the central directory
        .u64(n)
        .u64(n)
        .u64(cd.length)
        .u64(cdOffset)
        .done(),
      new Bytes().u32(SIG_LOCATOR64).u32(0).u64(cdEnd).u32(1).done(),
    );
  }
  chunks.push(
    new Bytes()
      .u32(SIG_EOCD)
      .u16(0)
      .u16(0)
      .u16(o.zip64 ? MAX16 : n)
      .u16(o.zip64 ? MAX16 : n)
      .u32(o.zip64 ? MAX32 : cd.length)
      .u32(o.zip64 ? MAX32 : cdOffset)
      .u16(comment.length)
      .bytes(comment)
      .done(),
  );
  return concat(chunks);
}
