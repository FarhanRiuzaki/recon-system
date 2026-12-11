// A file feed's FTP or SFTP server (spec 2026-12-01 §4): connect, list a folder, look at a file, download it or read its
// first bytes; and upload a file (a report's delivery, DEC-072). The only file that imports basic-ftp and ssh2. A failure is a FileServerError: a kind and one fixed
// sentence, never the server's text (it may echo the user or the path), so it can be shown and logged.
// - SFTP: the host key's fingerprint (SHA256:<base64>, as OpenSSH prints it) is read on every connect; with a pinned key
//   a different one is refused before the password or key is sent.
// - A connection the server refused or dropped is tried again (kernel/db-retry.ts withConnectRetry: 3 attempts, 1 s then
//   3 s apart), counted per server (refusalStats, and the run's refusalTally: import_runs.refused_file).
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { stat as statLocal } from "node:fs/promises";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Client as FtpClient, type FTPContext, FTPError, type FTPResponse } from "basic-ftp";
import { connectForPassiveTransfer } from "basic-ftp/dist/transfer";
import { Client as SshClient, type ConnectConfig, type SFTPWrapper } from "ssh2";
import type { FileEngine } from "@starterkit/shared/import-files";
import { type DbTarget, withConnectRetry } from "../../kernel/db-retry";

/** What the server is (the form's fields) and how the user proves who they are. */
export type ServerOptions = { engine: FileEngine; host: string; port: number; user: string; tls: boolean; connectTimeoutSeconds: number; hostKey: string | null };
export type ServerSecret = { password?: string; privateKey?: string; passphrase?: string };

export type FileServerErrorKind = "refused" | "timeout" | "host" | "login" | "host_key" | "tls" | "not_found" | "too_large" | "stopped" | "error";
const SENTENCE: Record<FileServerErrorKind, string> = {
  refused: "The server refused the connection or dropped it.",
  timeout: "The server didn't answer in time.",
  host: "The server's name couldn't be found.",
  login: "The server refused the user, or its password or key.",
  host_key: "The server's host key isn't the one confirmed for this feed: it may have been replaced, or someone may be in between. Test the connection and confirm the new key only if the change is expected.",
  tls: "The TLS handshake with the server failed.",
  not_found: "The folder or the file isn't on the server.",
  too_large: "The file is over the size limit for a feed's file.",
  stopped: "The work on the server was stopped: it took longer than allowed.",
  error: "The server answered with an error.",
};
/** Kinds that mean the server couldn't be reached or let in (Monitoring: Connection failing), not a missing file. */
export const SERVER_UNREACHABLE = new Set<FileServerErrorKind>(["refused", "timeout", "host", "login", "host_key", "tls"]);

export class FileServerError extends Error {
  constructor(readonly kind: FileServerErrorKind, readonly code: string | null = null, message = SENTENCE[kind]) {
    super(message);
    this.name = "FileServerError";
  }
}

/** A regular file of a folder. */
export type RemoteFile = { name: string; size: number; modifiedAt: Date | null };

export interface FileServer {
  /** The host key the server showed (SFTP), else null. */
  readonly hostKey: string | null;
  /** The regular files of `folder`. */
  list(folder: string): Promise<RemoteFile[]>;
  /** A file's size and modification time. */
  stat(path: string): Promise<{ size: number; modifiedAt: Date | null }>;
  /** Downloads `path` into the local file `to`, stopped past `maxBytes` (too_large); the bytes written. */
  download(path: string, to: string, maxBytes: number): Promise<number>;
  /** The first `max` bytes of `path` (all of it when smaller): `complete` = the whole file. */
  head(path: string, max: number): Promise<{ bytes: Uint8Array; complete: boolean }>;
  /**
   * Uploads the local file `from` to `path` (a report's delivery, DEC-072): written as `path` + ".part" first and
   * renamed when whole, so the other side never reads half a file; a file already at `path` is replaced. The bytes sent.
   */
  upload(from: string, path: string): Promise<number>;
  close(): Promise<void>;
}

/** How long one listing or look may take, and how long a transfer may go without a byte, before the connection is ended. */
export const serverLimits = { opMs: 60_000, stallMs: 60_000 };
/** A server's time to whole seconds (as import-biller's MDTM reads it). */
const whole = (d: Date | null | undefined): Date | null => (d ? new Date(Math.floor(d.getTime() / 1000) * 1000) : null);

/** `op`, failing as a timeout (and `end` called: the connection closed) when it takes longer than `ms`. */
async function timed<T>(ms: number, op: Promise<T>, end: () => void): Promise<T> {
  let timer: Timer | undefined;
  try {
    return await Promise.race([op, new Promise<never>((_, fail) => { timer = setTimeout(() => { end(); fail(new FileServerError("timeout", "operation")); }, ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A stop for the work on servers (a run past its longest time, an API answer past its deadline): every server opened
 * under it is closed when it stops, and no new connection or retry starts after.
 */
export class ServerStop {
  stopped = false;
  private readonly open = new Set<FileServer>();
  add(s: FileServer): void { this.open.add(s); if (this.stopped) void s.close().catch(() => {}); }
  remove(s: FileServer): void { this.open.delete(s); }
  stop(): void {
    this.stopped = true;
    for (const s of this.open) void s.close().catch(() => {});
  }
}

/** The OpenSSH fingerprint of a raw host key: SHA256:<base64 without padding>. */
export const fingerprintOf = (key: Buffer): string => `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;

const NET_REFUSED = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE", "ECONNABORTED", "EHOSTUNREACH", "ENETUNREACH"]);
const NET_HOST = new Set(["ENOTFOUND", "EAI_AGAIN"]);
const codeOf = (e: unknown): string | null => {
  const c = (e as { code?: unknown }).code;
  return typeof c === "string" || typeof c === "number" ? String(c) : null;
};

/** Any error of a connect or an operation as a FileServerError (the server's own text dropped). */
function asServerError(e: unknown, stage: "connect" | "op"): FileServerError {
  if (e instanceof FileServerError) return e;
  const code = codeOf(e);
  const msg = String((e as { message?: unknown }).message ?? "");
  const level = (e as { level?: unknown }).level;
  if (code && NET_REFUSED.has(code)) return new FileServerError("refused", code);
  if (code && NET_HOST.has(code)) return new FileServerError("host", code);
  if (code === "ETIMEDOUT" || level === "client-timeout" || /^Timeout\b/i.test(msg)) return new FileServerError("timeout", code ?? "timeout");
  if (level === "client-authentication") return new FileServerError("login", "auth");
  if (e instanceof FTPError) {
    if (e.code === 530) return new FileServerError("login", "530");
    if (e.code === 550 || e.code === 450) return new FileServerError("not_found", String(e.code));
    return new FileServerError("error", String(e.code));
  }
  if (code && /^ERR_TLS|CERT|SSL/i.test(code)) return new FileServerError("tls", code);
  // ssh2: the socket closed before the handshake ended (a server dropping the connection), or SFTP's "no such file"
  if (level === "client-socket" || level === "protocol" || /Connection lost before handshake|socket hang up|closed/i.test(msg)) return new FileServerError("refused", code ?? "closed");
  if (code === "2" || /No such file/i.test(msg)) return new FileServerError("not_found", code);
  return new FileServerError(stage === "connect" ? "refused" : "error", code);
}

/** A local file system error (writing the download) stays as it is; anything else is the server's. */
const isLocal = (e: unknown): boolean => typeof (e as { syscall?: unknown }).syscall === "string" && typeof (e as { path?: unknown }).path === "string";
/** An operation's failure: the server's as a FileServerError, a local one as it came. */
async function guarded<T>(op: () => Promise<T>): Promise<T> {
  try {
    return await op();
  } catch (e) {
    throw isLocal(e) ? e : asServerError(e, "op");
  }
}

// ---- FTP (basic-ftp): binary transfers, passive mode, explicit TLS when asked.

class Ftp implements FileServer {
  readonly hostKey = null;
  constructor(private readonly c: FtpClient) {}
  list(folder: string): Promise<RemoteFile[]> { return guarded(() => this.listing(folder)); }
  private async listing(folder: string): Promise<RemoteFile[]> {
    const all = await this.c.list(folder);
    const out: RemoteFile[] = [];
    for (const f of all) if (f.isFile) out.push({ name: f.name.replace(/^.*\//, ""), size: f.size, modifiedAt: whole(f.modifiedAt) });
    return out;
  }
  stat(path: string): Promise<{ size: number; modifiedAt: Date | null }> { return guarded(() => this.stating(path)); }
  private async stating(path: string): Promise<{ size: number; modifiedAt: Date | null }> {
    const size = await this.c.size(path);
    const modifiedAt = await this.c.lastMod(path).catch(() => null);
    return { size, modifiedAt: whole(modifiedAt) };
  }
  download(path: string, to: string, maxBytes: number): Promise<number> {
    return guarded(async () => {
      const out = createWriteStream(to);
      let n = 0;
      let over = false;
      const counted = new Writable({
        write(chunk: Buffer, _e, cb) {
          n += chunk.length;
          if (n > maxBytes) { over = true; cb(new Error("too large")); return; }
          out.write(chunk, cb);
        },
        final(cb) { out.end(cb); },
      });
      // a local write failing (a full disk) ends the transfer with its error, never as an unhandled stream error
      out.once("error", (e) => counted.destroy(e));
      try {
        await this.c.downloadTo(counted, path);
      } catch (e) {
        out.destroy();
        if (!over) throw e;
        this.c.close(); // an aborted transfer leaves the control connection unusable
        throw new FileServerError("too_large", "size");
      }
      return n;
    });
  }
  head(path: string, max: number): Promise<{ bytes: Uint8Array; complete: boolean }> { return guarded(() => this.heading(path, max)); }
  private async heading(path: string, max: number): Promise<{ bytes: Uint8Array; complete: boolean }> {
    const parts: Buffer[] = [];
    let n = 0;
    let complete = true;
    const sink = new Writable({
      write(chunk: Buffer, _e, cb) {
        parts.push(chunk);
        n += chunk.length;
        if (n > max) { complete = false; cb(new Error("enough")); return; }
        cb();
      },
    });
    try {
      await this.c.downloadTo(sink, path);
    } catch (e) {
      if (complete) throw e;
      // stopped on purpose: the control connection can't be trusted after an aborted transfer, so it is closed
      this.c.close();
    }
    const all = Buffer.concat(parts);
    return { bytes: complete ? all : all.subarray(0, max), complete };
  }
  upload(from: string, path: string): Promise<number> {
    return guarded(async () => {
      const part = `${path}.part`;
      const size = (await statLocal(from)).size;
      await this.c.uploadFrom(from, part);
      try {
        await this.c.rename(part, path);
      } catch {
        // a server that won't rename over a file: the old one goes first
        await this.c.remove(path, true);
        await this.c.rename(part, path);
      }
      return size;
    });
  }
  async close(): Promise<void> {
    this.c.close();
  }
}

/**
 * Passive mode on the control connection's own address: the port PASV answers, never its address (a server, or someone
 * in between, can't send the data connection elsewhere; a server behind NAT that names its private address still works).
 */
async function passiveOnControlHost(ftp: FTPContext): Promise<FTPResponse> {
  const res = await ftp.request("PASV");
  const m = /(?<!\d)\d{1,3},\d{1,3},\d{1,3},\d{1,3},(\d{1,3}),(\d{1,3})(?!\d)/.exec(res.message);
  const host = ftp.socket.remoteAddress?.replace(/^::ffff:/i, "");
  if (!m || !host) throw new Error("PASV answer unreadable");
  await connectForPassiveTransfer(host, (Number(m[1]) & 255) * 256 + (Number(m[2]) & 255), ftp);
  return res;
}

async function openFtp(o: ServerOptions, s: ServerSecret): Promise<FileServer> {
  // the socket timeout is an idle timeout on the control and data connections: a stalled listing or transfer ends
  const c = new FtpClient(Math.max(o.connectTimeoutSeconds * 1000, serverLimits.stallMs));
  try {
    await c.access({ host: o.host, port: o.port, user: o.user, password: s.password ?? "", secure: o.tls ? true : false });
    c.prepareTransfer = passiveOnControlHost;
    return new Ftp(c);
  } catch (e) {
    c.close();
    throw asServerError(e, "connect");
  }
}

// ---- SFTP (ssh2, its pure JavaScript path).

const S_IFMT = 0o170000, S_IFREG = 0o100000;
const sftpCall = <T>(fn: (cb: (err: Error | null | undefined, v: T) => void) => void): Promise<T> =>
  new Promise((ok, fail) => fn((err, v) => (err ? fail(err) : ok(v))));

class Sftp implements FileServer {
  constructor(private readonly conn: SshClient, private readonly sftp: SFTPWrapper, readonly hostKey: string | null) {}
  list(folder: string): Promise<RemoteFile[]> { return guarded(() => this.listing(folder)); }
  private async listing(folder: string): Promise<RemoteFile[]> {
    const all = await timed(serverLimits.opMs, sftpCall<{ filename: string; attrs: { mode: number; size: number; mtime: number } }[]>((cb) => this.sftp.readdir(folder, cb as never)), () => this.conn.end());
    return all.filter((f) => (f.attrs.mode & S_IFMT) === S_IFREG)
      .map((f) => ({ name: f.filename, size: Number(f.attrs.size), modifiedAt: f.attrs.mtime ? new Date(Math.floor(f.attrs.mtime) * 1000) : null }));
  }
  stat(path: string): Promise<{ size: number; modifiedAt: Date | null }> { return guarded(() => this.stating(path)); }
  private async stating(path: string): Promise<{ size: number; modifiedAt: Date | null }> {
    const a = await timed(serverLimits.opMs, sftpCall<{ size: number; mtime: number }>((cb) => this.sftp.stat(path, cb as never)), () => this.conn.end());
    return { size: Number(a.size), modifiedAt: a.mtime ? new Date(Math.floor(a.mtime) * 1000) : null };
  }
  download(path: string, to: string, maxBytes: number): Promise<number> {
    return guarded(async () => {
      let n = 0;
      let fault: FileServerError | null = null;
      const src = this.sftp.createReadStream(path);
      // a transfer that goes quiet for stallMs, or passes maxBytes, is stopped and the connection ended
      let quiet: Timer | undefined;
      const stop = (e: FileServerError) => { fault = e; src.destroy(e); this.conn.end(); };
      const watch = () => { clearTimeout(quiet); quiet = setTimeout(() => stop(new FileServerError("timeout", "stalled")), serverLimits.stallMs); };
      watch();
      src.on("data", (b: Buffer) => { n += b.length; watch(); if (n > maxBytes) stop(new FileServerError("too_large", "size")); });
      try {
        await pipeline(src, createWriteStream(to));
      } catch (e) {
        throw fault ?? e;
      } finally {
        clearTimeout(quiet);
      }
      return n;
    });
  }
  head(path: string, max: number): Promise<{ bytes: Uint8Array; complete: boolean }> { return guarded(() => this.heading(path, max)); }
  private async heading(path: string, max: number): Promise<{ bytes: Uint8Array; complete: boolean }> {
    const size = (await this.stating(path)).size;
    if (size === 0) return { bytes: new Uint8Array(0), complete: true };
    const parts: Buffer[] = [];
    const src = this.sftp.createReadStream(path, { start: 0, end: Math.min(size, max) - 1 });
    await timed(serverLimits.opMs, (async () => { for await (const b of src) parts.push(b as Buffer); })(), () => { src.destroy(); this.conn.end(); });
    return { bytes: Buffer.concat(parts), complete: size <= max };
  }
  upload(from: string, path: string): Promise<number> {
    return guarded(async () => {
      const part = `${path}.part`;
      let n = 0;
      let fault: FileServerError | null = null;
      const src = createReadStream(from);
      const out = this.sftp.createWriteStream(part);
      // an upload that goes quiet for stallMs is stopped and the connection ended
      let quiet: Timer | undefined;
      const watch = () => { clearTimeout(quiet); quiet = setTimeout(() => { fault = new FileServerError("timeout", "stalled"); src.destroy(fault); this.conn.end(); }, serverLimits.stallMs); };
      watch();
      src.on("data", (b) => { n += b.length; watch(); });
      try {
        await pipeline(src, out);
      } catch (e) {
        throw fault ?? e;
      } finally {
        clearTimeout(quiet);
      }
      const rename = () => timed(serverLimits.opMs, sftpCall<void>((cb) => this.sftp.rename(part, path, cb as never)), () => this.conn.end());
      try {
        await rename();
      } catch {
        // SFTP's rename refuses an existing name: the old file goes first
        await timed(serverLimits.opMs, sftpCall<void>((cb) => this.sftp.unlink(path, cb as never)), () => this.conn.end()).catch(() => {});
        await rename();
      }
      return n;
    });
  }
  async close(): Promise<void> {
    this.conn.end();
  }
}

async function openSftp(o: ServerOptions, s: ServerSecret): Promise<FileServer> {
  const conn = new SshClient();
  let shown: string | null = null;
  let mismatch = false;
  const config: ConnectConfig = {
    host: o.host, port: o.port, username: o.user, readyTimeout: o.connectTimeoutSeconds * 1000,
    // a connection whose other end went silent is found and ended (3 unanswered keepalives, 10 s apart)
    keepaliveInterval: 10_000, keepaliveCountMax: 3,
    ...(s.privateKey ? { privateKey: s.privateKey, ...(s.passphrase ? { passphrase: s.passphrase } : {}) } : { password: s.password ?? "" }),
    // the key is checked before anything of the user's is sent; a pinned key that differs ends the connect
    hostVerifier: (key: Buffer) => {
      shown = fingerprintOf(key);
      mismatch = !!o.hostKey && o.hostKey !== shown;
      return !mismatch;
    },
  };
  try {
    await new Promise<void>((ok, fail) => {
      conn.once("ready", () => ok()).once("error", fail).once("close", () => fail(Object.assign(new Error("closed"), { level: "client-socket" })));
      try { conn.connect(config); } catch (e) { fail(e); }
    });
    const sftp = await sftpCall<SFTPWrapper>((cb) => conn.sftp(cb as never));
    // later errors of the connection (a drop mid-transfer) surface through the operation that was running
    conn.on("error", () => {});
    return new Sftp(conn, sftp, shown);
  } catch (e) {
    // a connect that failed may still see its socket reset while it ends: that late error has no one else to hear it
    conn.on("error", () => {});
    conn.end();
    if (mismatch) throw Object.assign(new FileServerError("host_key", "host_key"), { shown });
    if (codeOf(e) === null && /parse|key|passphrase|Unsupported/i.test(String((e as Error).message)) && s.privateKey) throw new FileServerError("login", "key");
    throw asServerError(e, "connect");
  }
}

/** How a server is opened; tests swap it (never a real server). */
export const fileServerHooks = {
  open: (o: ServerOptions, s: ServerSecret): Promise<FileServer> => (o.engine === "ftp" ? openFtp(o, s) : openSftp(o, s)),
};

/** The server as a connection target (refusals are counted per target): engine, host and port; never the user. */
export const serverTarget = (o: Pick<ServerOptions, "engine" | "host" | "port">): DbTarget => ({ host: `${o.engine}://${o.host.toLowerCase()}:${o.port}`, database: null });
/** Whether a counted target is a file server (serverTarget's form). */
export const isServerTarget = (t: DbTarget): boolean => !!t.host && /^s?ftp:\/\//.test(t.host);

/**
 * `fn` on an open server, then closed. A refused or dropped connection (at connect or while `fn` runs) is tried again on
 * a fresh one, up to 3 attempts; anything else (a wrong password, a changed host key, a missing file) fails at once.
 * `fn` must be safe to run again (a look, a download over the same local file).
 */
export async function withServer<T>(o: ServerOptions, s: ServerSecret, fn: (srv: FileServer) => Promise<T>, stop?: ServerStop): Promise<T> {
  const stopped = () => new FileServerError("stopped", "stopped");
  return withConnectRetry(async () => {
    if (stop?.stopped) throw stopped();
    const srv = await fileServerHooks.open(o, s);
    stop?.add(srv);
    try {
      return await fn(srv);
    } catch (e) {
      // the connection was closed because the work was stopped: say so, whatever the operation saw
      throw stop?.stopped ? stopped() : e;
    } finally {
      stop?.remove(srv);
      await srv.close().catch(() => {});
    }
  }, { target: serverTarget(o), what: "file server", retryIf: (e) => !stop?.stopped && e instanceof FileServerError && e.kind === "refused" });
}
