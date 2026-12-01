// Import file feeds, stage 3 (docs/superpowers/specs/2026-12-01-import-file-feeds-design.md §6): zip packages. A file
// feed's location may say its file is a zip, which members the feed takes (a name pattern whose date tokens are the File
// date) and whether it is password-protected; the password itself is stored encrypted with the feed's server secret.
import { z } from "zod";
import { memberPatternProblem, ZIP_MEMBER_NAME_MAX, ZIP_PASSWORD_MAX, ZIP_TAKE } from "../import-files";

/**
 * The location's file is a zip (spec §6): `member` = the name pattern of the members the feed reads (date tokens, `*`);
 * `take` one (exactly one member matches, one file → one table) or all (every matching member, each read on its own,
 * many files → one table, its rows tagged with their member in `source_member`); `encrypted` = the members need the
 * zip's password (ZipCrypto or WinZip AES), stored with the feed's server.
 */
export const ImportFilePackage = z.strictObject({
  kind: z.literal("zip"),
  member: z.string().trim().min(1).max(255).superRefine((v, c) => {
    const why = memberPatternProblem(v);
    if (why) c.addIssue({ code: "custom", message: why });
  }),
  take: z.enum(ZIP_TAKE),
  encrypted: z.boolean(),
});
export type ImportFilePackage = z.infer<typeof ImportFilePackage>;

/** A zip's password as typed: used for one read (a detect, a preview) or stored on save, never answered. */
export const ImportZipPassword = z.string().min(1).max(ZIP_PASSWORD_MAX);
/** A member picked by name (a detect reads that one). */
export const ImportZipMemberName = z.string().min(1).max(ZIP_MEMBER_NAME_MAX);

/** A member of a zip as its central directory lists it; `matches` = its name fits the feed's member pattern for the date. */
export const ImportZipMemberDto = z.object({
  name: z.string(),
  /** Bytes once uncompressed, as the zip says. */
  size: z.number().int(),
  /** Bytes in the zip. */
  packed: z.number().int(),
  /** The member's time as the zip stores it (no time zone: the sender's clock), YYYY-MM-DDTHH:MM:SS; null when the zip has none. */
  modifiedAt: z.string().nullable(),
  /** Password-protected, and how: ZipCrypto (legacy) or WinZip AES. */
  encryption: z.enum(["none", "zipcrypto", "aes"]),
  matches: z.boolean(),
  /** Why this member can't be read (a nested zip, a compression method not supported), else null. */
  problem: z.string().nullable(),
});
export type ImportZipMemberDto = z.infer<typeof ImportZipMemberDto>;

/**
 * A date's zip and its members (POST …/members, and a detect of a zip): the zip (its path on the server or its name,
 * bytes, where it was read from), the member pattern resolved for the date, the members (matching ones first, at most
 * FILE_LIST_MAX: `truncated`), and why the feed couldn't read it as set (no member matches, several where it takes one).
 */
export const ImportZipDto = z.object({
  file: z.object({ name: z.string(), path: z.string().nullable(), size: z.number().int(), from: z.enum(["server", "kept", "upload"]) }),
  pattern: z.string().nullable(),
  members: z.array(ImportZipMemberDto),
  total: z.number().int(),
  truncated: z.boolean(),
  problem: z.string().nullable(),
  /** The member a detect read, else null. */
  member: z.string().nullable(),
});
export type ImportZipDto = z.infer<typeof ImportZipDto>;

/** One member a run or a preview read: its name, bytes, rows, and its own totals check (a report's), else null. */
export const ImportZipReadMemberDto = z.object({ name: z.string(), size: z.number().int(), rows: z.number().int(), totals: z.string().nullable() });
export type ImportZipReadMemberDto = z.infer<typeof ImportZipReadMemberDto>;
