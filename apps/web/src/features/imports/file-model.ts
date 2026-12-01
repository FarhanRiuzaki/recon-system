// An Import file feed (spec 2026-12-01, stage 1) on screen, pure: its server as a form (FTP or SFTP, a password or a
// private key, the SFTP host key confirmed), where its file is (a path with date tokens, a date offset, the readiness
// wait) and how it is read (the file reader's format and the columns' names), each with its checks in the API's words,
// and the spec those parts make. One implementation for the New feed wizard and the feed's tabs.
import type {
  ImportFileConnectionBody, ImportFileConnectionDto, ImportFileConnectionTyped, ImportFileFeedSpec, ImportFileLocation, ImportFileRead,
} from "@starterkit/shared/contracts/imports";
import type { FileFormat } from "@starterkit/shared/contracts/sources";
import {
  FILE_COLUMN_NAME, FILE_DEFAULT_PORT, FILE_OFFSET_MAX, FILE_READY_SECONDS, FILE_READY_SECONDS_MAX, type FileEngine, HOST_KEY_FINGERPRINT, locationProblem, resolveLocation,
} from "@starterkit/shared/import-files";
import { appDayStart, formatDate } from "@starterkit/ui/lib/format";

// ---- The server

export type ConnectionDraft = {
  engine: FileEngine; host: string; port: string; user: string; tls: boolean; auth: "password" | "key";
  password: string; privateKey: string; passphrase: string; timeout: string;
  /** The SFTP host key the user confirmed (pinned on save); null = none yet. */
  hostKey: string | null;
};

/** A saved server as a form (its secret never comes back: empty = keep the stored one), or a new one. */
export function connectionDraftOf(c?: ImportFileConnectionDto | null): ConnectionDraft {
  return {
    engine: c?.engine ?? "sftp", host: c?.host ?? "", port: String(c?.port ?? FILE_DEFAULT_PORT[c?.engine ?? "sftp"]), user: c?.user ?? "", tls: c?.tls ?? false,
    auth: c?.auth ?? "password", password: "", privateKey: "", passphrase: "", timeout: String(c?.connectTimeoutSeconds ?? 15), hostKey: c?.hostKey ?? null,
  };
}

/** The other engine's port when the port was still this one's default. */
export function withEngine(d: ConnectionDraft, engine: FileEngine): ConnectionDraft {
  const port = d.port === String(FILE_DEFAULT_PORT[d.engine]) || !d.port.trim() ? String(FILE_DEFAULT_PORT[engine]) : d.port;
  return { ...d, engine, port, tls: engine === "sftp" ? false : d.tls, auth: engine === "ftp" ? "password" : d.auth, hostKey: engine === "ftp" ? null : d.hostKey };
}

export type ConnectionErrors = Partial<Record<"host" | "port" | "user" | "password" | "privateKey" | "timeout" | "hostKey", string>>;

/**
 * What keeps the server from saving (`stored`: a secret is saved for this sign-in, so it may be left empty), or from a
 * test (`test`: a host key need not be confirmed yet).
 */
export function connectionProblems(d: ConnectionDraft, o: { stored: boolean; test?: boolean }): ConnectionErrors {
  const e: ConnectionErrors = {};
  if (!d.host.trim()) e.host = "Enter the server's name or address.";
  else if (d.host.trim().length > 255) e.host = "Keep the server's name under 256 characters.";
  const port = Number(d.port);
  if (!/^\d{1,5}$/.test(d.port.trim()) || port < 1 || port > 65535) e.port = "Use a port from 1 to 65535.";
  if (!d.user.trim()) e.user = "Enter the user the server knows.";
  if (d.auth === "password" && !d.password && !o.stored) e.password = "Enter the password.";
  if (d.auth === "key" && !d.privateKey.trim() && !o.stored) e.privateKey = "Paste the private key.";
  if (d.auth === "key" && d.privateKey.trim() && !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(d.privateKey)) e.privateKey = "Paste the whole private key, from its BEGIN line to its END line.";
  const t = Number(d.timeout);
  if (!/^\d{1,3}$/.test(d.timeout.trim()) || t < 1 || t > 120) e.timeout = "Use whole seconds, 1 to 120.";
  if (!o.test && d.engine === "sftp" && !d.hostKey) e.hostKey = "Test the connection and confirm the server's host key.";
  return e;
}

/** The secret as typed (only what this sign-in uses), or nothing when left empty. */
const secretOf = (d: ConnectionDraft) => (d.auth === "password"
  ? (d.password ? { password: d.password } : {})
  : (d.privateKey.trim() ? { privateKey: d.privateKey.trim(), ...(d.passphrase ? { passphrase: d.passphrase } : {}) } : {}));
const fieldsOf = (d: ConnectionDraft) => ({
  engine: d.engine, host: d.host.trim(), port: Number(d.port), user: d.user.trim(), tls: d.engine === "ftp" && d.tls, auth: d.engine === "ftp" ? "password" as const : d.auth,
  connectTimeoutSeconds: Number(d.timeout),
});

/** PUT …/connection's body: the secret only when typed (else the stored one stays). */
export const connectionBody = (d: ConnectionDraft): ImportFileConnectionBody => ({ ...fieldsOf(d), ...secretOf(d), hostKey: d.engine === "sftp" ? d.hostKey : null });

/** A test's or a preview's `connection`: the key expected is the confirmed one, else none (any key is shown). */
export const typedConnection = (d: ConnectionDraft): ImportFileConnectionTyped => ({ ...fieldsOf(d), ...secretOf(d), hostKey: d.engine === "sftp" ? d.hostKey : null });

/**
 * The body of a connection test: the server as typed and, when a location is known, only the parts a test looks at
 * (its path and date offset; the API refuses any other key, such as a saved location's `readySeconds`).
 */
export const testBody = (d: ConnectionDraft, location: Pick<ImportFileLocation, "path" | "offsetDays"> | null | undefined, date: string) =>
  ({ connection: typedConnection(d), ...(location ? { location: lookAt(location), date } : {}) });

/** The part of a location a test or a detect looks at: its path and date offset (their routes refuse any other key). */
export const lookAt = (l: Pick<ImportFileLocation, "path" | "offsetDays">) => ({ path: l.path, offsetDays: l.offsetDays });

/** What changed from the saved server, besides the secret (whose emptiness means "keep"). */
export const connectionDirty = (d: ConnectionDraft, saved: ImportFileConnectionDto | null): boolean => {
  const base = connectionDraftOf(saved);
  return !saved || (["engine", "host", "port", "user", "tls", "auth", "timeout", "hostKey"] as const).some((k) => d[k] !== base[k]) || !!d.password || !!d.privateKey.trim();
};

/** A host key fingerprint as OpenSSH prints it (SHA256:…). */
export const isFingerprint = (s: string) => HOST_KEY_FINGERPRINT.test(s);

// ---- Where the file is

export type LocationDraft = { path: string; offset: string; ready: string };
export const LOCATION_DEFAULT: LocationDraft = { path: "", offset: "0", ready: String(FILE_READY_SECONDS) };
export const locationDraftOf = (l?: ImportFileLocation): LocationDraft =>
  (l ? { path: l.path, offset: String(l.offsetDays), ready: String(l.readySeconds) } : LOCATION_DEFAULT);
const int = (s: string) => (/^-?\d{1,4}$/.test(s.trim()) ? Number(s) : NaN);

export type LocationErrors = Partial<Record<"path" | "offset" | "ready", string>>;
export function locationProblems(d: LocationDraft): LocationErrors {
  const e: LocationErrors = {};
  const p = locationProblem(d.path);
  if (p) e.path = p;
  const o = int(d.offset);
  if (Number.isNaN(o) || Math.abs(o) > FILE_OFFSET_MAX) e.offset = `Use whole days, -${FILE_OFFSET_MAX} to ${FILE_OFFSET_MAX}.`;
  const r = int(d.ready);
  if (Number.isNaN(r) || r < 0 || r > FILE_READY_SECONDS_MAX) e.ready = `Use whole seconds, 0 to ${FILE_READY_SECONDS_MAX}.`;
  return e;
}
export const locationOf = (d: LocationDraft): ImportFileLocation => ({ path: d.path.trim(), offsetDays: int(d.offset), readySeconds: int(d.ready) });

/** The path a MIS date resolves to, as the form's example says it ("MIS 3 Oct 2026 → /20261004/X_04102026.TXT"); null while the path is wrong. */
export function locationExample(d: Pick<LocationDraft, "path" | "offset">, misDate: string): string | null {
  if (locationProblem(d.path) || Number.isNaN(int(d.offset))) return null;
  return `MIS ${formatDate(appDayStart(misDate))} ${misDate.slice(0, 4)} → ${resolveLocation(d.path, misDate, int(d.offset)).path}`;
}

// ---- How it is read

/** A new feed's reading before a sample is read: delimited, no header. */
export const READ_DEFAULT: ImportFileRead = { format: { kind: "delimited", delimiter: ";", quote: null, header: false, encoding: "utf-8" }, columns: [] };

/** Detection's columns as names a mapping can read: each once, trimmed, `col_NN` for an empty one. */
export function columnsFromDetect(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map((n, i) => {
    let name = n.trim().replace(/["\\]/g, "") || `col_${String(i + 1).padStart(2, "0")}`;
    if (!FILE_COLUMN_NAME.test(name)) name = `col_${String(i + 1).padStart(2, "0")}`;
    while (seen.has(name)) name = `${name}_${i + 1}`;
    seen.add(name);
    return name;
  });
}

/** How many columns a format gives a row (null: as many as the sample's rows have). */
export const formatColumns = (f: FileFormat): number | null => (f.kind === "fixed_width" ? f.columns.length : null);

export type ReadErrors = Partial<Record<"format" | "columns", string>>;
export function readProblems(r: ImportFileRead | null): ReadErrors {
  if (!r) return { format: "Read a sample of the file first: its columns are what the table is mapped from." };
  const e: ReadErrors = {};
  if ((r.format.kind as string) === "excel") e.format = "A file feed reads delimited or fixed-width text files.";
  if (!r.columns.length) e.columns = "Read a sample of the file first: its columns are what the table is mapped from.";
  else if (new Set(r.columns).size !== r.columns.length) e.columns = "Give each column its own name.";
  else if (r.columns.some((c) => !FILE_COLUMN_NAME.test(c))) e.columns = "A column's name can't hold a quote, a backslash or a control character.";
  else if (formatColumns(r.format) !== null && formatColumns(r.format) !== r.columns.length) e.columns = "Name as many columns as the format cuts each line into.";
  return e;
}

/** A file feed's spec with these parts (the rest kept); a part left null stays out. */
export function fileSpecWith(spec: ImportFileFeedSpec, parts: { location?: ImportFileLocation | null; read?: ImportFileRead | null }): ImportFileFeedSpec {
  const { location: l, read: r, ...rest } = spec;
  const location = parts.location === undefined ? l : parts.location ?? undefined;
  const read = parts.read === undefined ? r : parts.read ?? undefined;
  return { ...rest, ...(location ? { location } : {}), ...(read ? { read } : {}) };
}
