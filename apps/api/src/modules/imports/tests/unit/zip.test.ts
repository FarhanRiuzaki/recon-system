// The zip package reader (spec 2026-12-01 §6, stage 3) on synthetic zips built by the test writer: stored and deflate,
// data descriptors, ZIP64 (entries and end records), a self-extractor's prefix, ZipCrypto and WinZip AES (128/192/256,
// AE-1/AE-2) with right and wrong passwords and tampered bytes, and every refusal: not a zip, too many entries, unsafe
// and duplicate names, overlapping members, a lying size, a zip bomb by its ratio, the member and total budgets, a
// nested zip, a method not supported. Directory entries are skipped.
import { describe, expect, it } from "bun:test";
import { buildZip, type ZipEntryIn } from "../../../../../test/helpers/zip-writer";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { bytesSource, fileSource, memberBytes, readZipDirectory, ZipError, type ZipLimits, type ZipMember } from "../../zip";

const LIMITS: ZipLimits = { members: 1000, memberBytes: 64 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, ratio: 500 };
const TEXT = Array.from({ length: 400 }, (_, i) => `20261130;REF${String(i).padStart(6, "0")};${(i * 1250).toString()};OK`).join("\n");

async function all(it: AsyncIterable<Uint8Array>): Promise<string> {
  const parts: Uint8Array[] = [];
  for await (const c of it) parts.push(c);
  return new TextDecoder().decode(Buffer.concat(parts));
}
const dir = (z: Uint8Array, limits: Partial<ZipLimits> = {}) => readZipDirectory(bytesSource(z), { ...LIMITS, ...limits });
async function read(z: Uint8Array, name: string, password: string | null = null, limits: Partial<ZipLimits> = {}, budget?: { left: number }): Promise<string> {
  const ms = await dir(z, limits);
  const m = ms.find((x) => x.name === name)!;
  return all(memberBytes(bytesSource(z), m, { password, limits: { ...LIMITS, ...limits }, budget }));
}
const fails = async (p: Promise<unknown>): Promise<ZipError> => {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ZipError);
  return e as ZipError;
};

describe("reading members", () => {
  it("stored and deflate, with and without data descriptors, a UTF-8 name, a folder skipped, the DOS time kept", async () => {
    const z = buildZip([
      { name: "out/", directory: true },
      { name: "out/a.txt", data: TEXT, method: "store" },
      { name: "b.txt", data: TEXT },
      { name: "c.txt", data: TEXT, descriptor: true },
      { name: "d.txt", data: TEXT, method: "store", descriptor: true },
      { name: "é.txt", data: "x", modified: new Date(Date.UTC(2026, 10, 30, 23, 59, 58)) },
      { name: "empty.txt", data: "" },
    ]);
    const ms = await dir(z);
    expect(ms.map((m) => m.name)).toEqual(["out/a.txt", "b.txt", "c.txt", "d.txt", "é.txt", "empty.txt"]);
    expect(ms.find((m) => m.name === "é.txt")!.modifiedAt).toBe("2026-11-30T23:59:58");
    for (const n of ["out/a.txt", "b.txt", "c.txt", "d.txt"]) expect(await read(z, n)).toBe(TEXT);
    expect(await read(z, "empty.txt")).toBe("");
    expect(ms.find((m) => m.name === "b.txt")!.packed).toBeLessThan(TEXT.length);
  });

  it("ZIP64: entries whose sizes and offset sit in the ZIP64 extra field, and ZIP64 end records; a self-extractor's prefix", async () => {
    const z = buildZip([{ name: "a.txt", data: TEXT, zip64: true }, { name: "b.txt", data: TEXT, zip64: true, descriptor: true }, { name: "c.txt", data: TEXT }], { zip64: true, comment: "PK\u0005\u0006 in a comment" });
    expect((await dir(z)).map((m) => [m.name, m.size])).toEqual([["a.txt", TEXT.length], ["b.txt", TEXT.length], ["c.txt", TEXT.length]]);
    for (const n of ["a.txt", "b.txt", "c.txt"]) expect(await read(z, n)).toBe(TEXT);
    const sfx = buildZip([{ name: "a.txt", data: TEXT }], { prefix: new Uint8Array(1500).fill(0x4d) });
    expect(await read(sfx, "a.txt")).toBe(TEXT);
  });

  it("a sample may stop early: nothing past what it read is checked", async () => {
    const z = buildZip([{ name: "a.txt", data: TEXT.repeat(50) }]);
    const m = (await dir(z))[0]!;
    for await (const c of memberBytes(bytesSource(z), m, { password: null, limits: LIMITS })) { expect(c.length).toBeGreaterThan(0); break; }
  });
});

describe("passwords", () => {
  const cases: { label: string; e: ZipEntryIn["encrypt"]; descriptor?: boolean; method?: "store" | "deflate" }[] = [
    { label: "ZipCrypto", e: { kind: "zipcrypto", password: "s3cret" } },
    { label: "ZipCrypto with a data descriptor (its check byte is the time's)", e: { kind: "zipcrypto", password: "s3cret" }, descriptor: true },
    { label: "ZipCrypto stored", e: { kind: "zipcrypto", password: "s3cret" }, method: "store" },
    { label: "AES-256 AE-2", e: { kind: "aes", password: "s3cret", strength: 256, vendor: 2 } },
    { label: "AES-256 AE-1 (its CRC checked too)", e: { kind: "aes", password: "s3cret", strength: 256, vendor: 1 } },
    { label: "AES-128 AE-1 stored", e: { kind: "aes", password: "s3cret", strength: 128, vendor: 1 }, method: "store" },
    { label: "AES-192 AE-2 with a descriptor", e: { kind: "aes", password: "s3cret", strength: 192, vendor: 2 }, descriptor: true },
  ];
  for (const c of cases) {
    it(`${c.label}: the right password reads it, a wrong one or none is said clearly`, async () => {
      const z = buildZip([{ name: "a.txt", data: TEXT, encrypt: c.e, descriptor: c.descriptor, method: c.method }]);
      expect((await dir(z))[0]!.encryption).toBe(c.e!.kind);
      expect(await read(z, "a.txt", "s3cret")).toBe(TEXT);
      const none = await fails(read(z, "a.txt", null));
      expect(none.kind).toBe("password");
      const wrong = await fails(read(z, "a.txt", "guess"));
      // ZipCrypto's one check byte lets 1 in 256 wrong passwords through: its CRC then says so
      expect(["wrong_password"]).toContain(wrong.kind);
      expect(wrong.message).not.toContain("s3cret");
    });
  }

  it("an AES member whose bytes were changed fails its authentication code; a ZipCrypto one its CRC", async () => {
    const aes = buildZip([{ name: "a.txt", data: TEXT, method: "store", encrypt: { kind: "aes", password: "pw", vendor: 2 } }]);
    const deflated = buildZip([{ name: "a.txt", data: TEXT, encrypt: { kind: "aes", password: "pw", vendor: 2 } }]);
    const md = (await dir(deflated))[0]!;
    const badD = new Uint8Array(deflated);
    for (let i = md.dataStart + 18; i < md.dataStart + 40; i++) badD[i]! ^= 0xff;
    expect((await fails(all(memberBytes(bytesSource(badD), md, { password: "pw", limits: LIMITS })))).kind).toBe("damaged");
    const m = (await dir(aes))[0]!;
    const bad = new Uint8Array(aes);
    bad[m.dataStart + 16 + 2 + 5]! ^= 0xff;
    expect((await fails(all(memberBytes(bytesSource(bad), m, { password: "pw", limits: LIMITS })))).message).toContain("integrity check");
    const zc = buildZip([{ name: "a.txt", data: TEXT, method: "store", encrypt: { kind: "zipcrypto", password: "pw" } }]);
    const mz = (await dir(zc))[0]!;
    const bad2 = new Uint8Array(zc);
    bad2[mz.dataStart + 40]! ^= 0x01;
    expect((await fails(all(memberBytes(bytesSource(bad2), mz, { password: "pw", limits: LIMITS })))).message).toContain("CRC");
  });
});

describe("refusals", () => {
  it("not a zip; a damaged directory; more entries than a package may hold", async () => {
    expect((await fails(dir(new TextEncoder().encode("hello, not a zip at all, just text....")))).kind).toBe("not_zip");
    const z = buildZip([{ name: "a.txt", data: TEXT }, { name: "b.txt", data: TEXT }]);
    expect((await fails(dir(z.subarray(0, z.length - 30)))).kind).toBe("not_zip");
    expect((await fails(dir(z, { members: 1 }))).kind).toBe("too_many");
  });

  it("names that would step out of a folder or hold a control character, and duplicate names (letter case ignored), refuse the zip", async () => {
    for (const name of ["../../etc/passwd", "/abs.txt", "a/../../b.txt", "..\\..\\win.ini", "C:/x.txt", "bad\u0001.txt"]) {
      const e = await fails(dir(buildZip([{ name: "ok.txt", data: "x" }, { name, data: "x" }])));
      expect(e.kind, name).toBe("unsafe_name");
    }
    expect((await fails(dir(buildZip([{ name: "A.TXT", data: "x" }, { name: "a.txt", data: "y" }])))).kind).toBe("duplicate");
    // a name with dots that stays in its folder is a name
    expect((await dir(buildZip([{ name: "a..b.txt", data: "x" }])))[0]!.name).toBe("a..b.txt");
  });

  it("members sharing their bytes (overlapping entries) are a zip bomb's trick", async () => {
    const z = buildZip([{ name: "a.txt", data: TEXT, method: "store" }, { name: "b.txt", data: TEXT, method: "store" }]);
    const ms = await dir(z);
    // point b's central entry at a's local header
    const bad = new Uint8Array(z);
    const dv = new DataView(bad.buffer);
    let p = -1;
    for (let i = bad.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { p = dv.getUint32(i + 16, true); break; }
    p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    dv.setUint32(p + 42, ms[0]!.offset, true);
    expect((await fails(dir(bad))).kind).toBe("bomb");
  });

  it("a zip bomb: by its declared ratio, by the bytes it really gives, by a size its header lies about; the member and total budgets", async () => {
    const zeros = new Uint8Array(8 * 1024 * 1024);
    const z = buildZip([{ name: "zeros.bin", data: zeros }]);
    expect((await fails(read(z, "zeros.bin", null, { ratio: 100 }))).kind).toBe("bomb");
    // a header that says it's small: past its declared size it stops
    const lie = buildZip([{ name: "zeros.bin", data: zeros, declaredSize: 2 * 1024 * 1024 }]);
    const e = await fails(read(lie, "zeros.bin", null, { ratio: 100_000 }));
    expect(e.kind).toBe("bomb");
    expect(e.message).toContain("more bytes than its header says");
    expect((await fails(read(z, "zeros.bin", null, { memberBytes: 1024 * 1024, ratio: 100_000 }))).kind).toBe("too_large");
    const two = buildZip([{ name: "a.txt", data: TEXT }, { name: "b.txt", data: TEXT }]);
    const budget = { left: TEXT.length + 10 };
    expect(await read(two, "a.txt", null, {}, budget)).toBe(TEXT);
    expect((await fails(read(two, "b.txt", null, {}, budget))).kind).toBe("too_large");
  });

  it("a member that is itself a zip is refused, by its bytes whatever its name", async () => {
    const inner = buildZip([{ name: "x.txt", data: TEXT }]);
    for (const method of ["store", "deflate"] as const) {
      const z = buildZip([{ name: "inner.dat", data: inner, method }]);
      expect((await fails(read(z, "inner.dat"))).kind).toBe("nested");
    }
  });

  it("a compression method other than stored and deflate is listed with why, and refused when read", async () => {
    const z = buildZip([{ name: "a.txt", data: TEXT }]);
    const bad = new Uint8Array(z);
    const dv = new DataView(bad.buffer);
    for (let i = 0; i < bad.length - 4; i++) if (dv.getUint32(i, true) === 0x02014b50) dv.setUint16(i + 10, 12, true);
    const m: ZipMember = (await dir(bad))[0]!;
    expect(m.problem).toContain("method 12");
    expect((await fails(all(memberBytes(bytesSource(bad), m, { password: null, limits: LIMITS })))).kind).toBe("unsupported");
  });

  it("a deflate stream cut short or garbled is damaged", async () => {
    const z = buildZip([{ name: "a.txt", data: TEXT }]);
    const m = (await dir(z))[0]!;
    const bad = new Uint8Array(z);
    for (let i = m.dataStart + 10; i < m.dataStart + 60; i++) bad[i] = 0xff;
    expect((await fails(all(memberBytes(bytesSource(bad), m, { password: null, limits: LIMITS })))).kind).toBe("damaged");
  });
});

describe("review fixes", () => {
  /** The central directory entry of member `k` (its offset in the zip). */
  const cdEntry = (z: Uint8Array, k = 0): number => {
    const dv = new DataView(z.buffer, z.byteOffset);
    let p = -1;
    for (let i = z.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { p = dv.getUint32(i + 16, true); break; }
    for (let j = 0; j < k; j++) p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
    return p;
  };

  it("a directory or a member offset outside the file is damaged, never read from elsewhere", async () => {
    const z = new Uint8Array(buildZip([{ name: "a.txt", data: TEXT }]));
    const dv = new DataView(z.buffer);
    // the end record says the directory is larger than the bytes before it
    const bad = new Uint8Array(z);
    for (let i = bad.length - 22; i >= 0; i--) if (new DataView(bad.buffer).getUint32(i, true) === 0x06054b50) { new DataView(bad.buffer).setUint32(i + 16, bad.length, true); break; }
    expect((await fails(dir(bad))).kind).toBe("damaged");
    // a member said to start past the directory
    const far = new Uint8Array(z);
    new DataView(far.buffer).setUint32(cdEntry(far) + 42, z.length - 10, true);
    expect((await fails(dir(far))).kind).toBe("damaged");
    expect(dv.getUint32(0, true)).toBe(0x04034b50);
  });

  it("an unencrypted member with a stray AES field keeps its own method and its CRC check", async () => {
    // the writer's AES entry, its encryption flag cleared: a plain member that happens to carry 0x9901
    const z = new Uint8Array(buildZip([{ name: "a.txt", data: TEXT, method: "store" }]));
    const m = (await dir(z))[0]!;
    expect(m.encryption).toBe("none");
    expect(await read(z, "a.txt")).toBe(TEXT);
    const aes = new Uint8Array(buildZip([{ name: "b.txt", data: TEXT, encrypt: { kind: "aes", password: "p" } }]));
    const p = cdEntry(aes);
    const dv = new DataView(aes.buffer);
    dv.setUint16(p + 8, dv.getUint16(p + 8, true) & ~1, true);
    const plain = (await dir(aes))[0]!;
    expect([plain.encryption, plain.aes, plain.method]).toEqual(["none", null, 99]);
    expect(plain.problem).toContain("method 99");
  });

  it("a kept copy that went away is an I/O failure, never a wrong password", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "zip-io-"));
    const file = path.join(folder, "p.zip");
    await writeFile(file, buildZip([{ name: "a.txt", data: TEXT, encrypt: { kind: "zipcrypto", password: "pw" } }]));
    const src = fileSource(file);
    const m = (await readZipDirectory(src, LIMITS))[0]!;
    await rm(folder, { recursive: true, force: true });
    const e = await fails(all(memberBytes(src, m, { password: "pw", limits: LIMITS })));
    expect(e.kind).toBe("io");
    expect(e.message).toBe("The kept copy of the zip couldn't be read: it may have been removed. Run the date again to download it.");
  });

  it("a member name over 1,024 characters refuses the zip, named", async () => {
    const e = await fails(dir(buildZip([{ name: `${"x".repeat(1100)}.txt`, data: "x" }])));
    expect(e.kind).toBe("unsafe_name");
    expect(e.message).toContain("over the 1,024");
  });

  it("AES counter mode across many blocks and odd chunk edges (256 KB, AE-1 CRC checked)", async () => {
    const big = Array.from({ length: 6000 }, (_, i) => `${i};${"y".repeat(i % 37)}`).join("\n");
    const z = buildZip([{ name: "a.txt", data: big, encrypt: { kind: "aes", password: "pw", strength: 128, vendor: 1 } }]);
    expect(await read(z, "a.txt", "pw")).toBe(big);
  });
});
