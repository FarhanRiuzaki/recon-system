// An FTP / SFTP server as a form, pure (one implementation for an Import file feed's server and a report's delivery
// connection): the draft (FTP or SFTP, a password or a private key, the SFTP host key confirmed), its checks in the
// API's words, and the parts of a request body it makes.
import { FILE_DEFAULT_PORT, type FileEngine } from "@starterkit/shared/import-files";

export type ConnectionDraft = {
  engine: FileEngine; host: string; port: string; user: string; tls: boolean; auth: "password" | "key";
  password: string; privateKey: string; passphrase: string; timeout: string;
  /** The SFTP host key the user confirmed (pinned on save); null = none yet. */
  hostKey: string | null;
  /** A zip package's password as typed (spec 2026-12-01 §6): stored encrypted with the secret; empty = keep the saved one. */
  zipPassword: string;
};

/** A saved server as a form (its secret never comes back: empty = keep the stored one), or a new one. */
/** What a saved server answers (never its secret). */
export type SavedServer = { engine: FileEngine; host: string; port: number; user: string; tls: boolean; auth: "password" | "key"; connectTimeoutSeconds: number; hostKey: string | null };

export function connectionDraftOf(c?: SavedServer | null): ConnectionDraft {
  return {
    engine: c?.engine ?? "sftp", host: c?.host ?? "", port: String(c?.port ?? FILE_DEFAULT_PORT[c?.engine ?? "sftp"]), user: c?.user ?? "", tls: c?.tls ?? false,
    auth: c?.auth ?? "password", password: "", privateKey: "", passphrase: "", timeout: String(c?.connectTimeoutSeconds ?? 15), hostKey: c?.hostKey ?? null, zipPassword: "",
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
export const secretOf = (d: ConnectionDraft) => (d.auth === "password"
  ? (d.password ? { password: d.password } : {})
  : (d.privateKey.trim() ? { privateKey: d.privateKey.trim(), ...(d.passphrase ? { passphrase: d.passphrase } : {}) } : {}));
export const fieldsOf = (d: ConnectionDraft) => ({
  engine: d.engine, host: d.host.trim(), port: Number(d.port), user: d.user.trim(), tls: d.engine === "ftp" && d.tls, auth: d.engine === "ftp" ? "password" as const : d.auth,
  connectTimeoutSeconds: Number(d.timeout),
});
