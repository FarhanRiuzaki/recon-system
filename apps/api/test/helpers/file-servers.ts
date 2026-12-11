// In-process FTP and SFTP servers for the Import file feed tests (spec 2026-12-01 §4), each serving a temporary folder
// read-only on 127.0.0.1. No container and no extra dependency: the FTP one is the few commands basic-ftp uses (passive
// mode, LIST, SIZE, MDTM, RETR), the SFTP one is ssh2's own Server (ssh2 is the API's SFTP client). `dropFirst` makes
// the next n connections close at once (a server refusing or dropping them); `files` writes, appends or removes a file.
// Both also take what a report's delivery sends (DEC-072): an upload (STOR / OPEN for writing), a rename and a delete,
// into folders that exist; `renameOver: false` makes a rename onto an existing file fail, as a strict server does.
import { mkdtemp, mkdir, rm, stat, readdir, readFile, writeFile, appendFile, utimes, rename, open } from "node:fs/promises";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Server as SshServer, utils } from "ssh2";
import { fingerprintOf } from "../../src/modules/imports";

export type TestServer = {
  port: number;
  root: string;
  /** Close the next `n` connections as soon as they open. */
  dropFirst(n: number): void;
  /** Connections opened so far (dropped ones included). */
  connections(): number;
  put(file: string, content: string | Uint8Array, mtime?: Date): Promise<void>;
  append(file: string, content: string): Promise<void>;
  remove(file: string): Promise<void>;
  close(): Promise<void>;
};

async function folder() {
  return mkdtemp(path.join(tmpdir(), "import-files-"));
}

/** A path under `root` (null when it would step out). */
function inside(root: string, cwd: string, p: string): string | null {
  const abs = path.posix.normalize(p.startsWith("/") ? p : path.posix.join(cwd, p));
  const full = path.join(root, abs);
  return full === root || full.startsWith(`${root}${path.sep}`) ? full : null;
}

function files(root: string) {
  return {
    async put(file: string, content: string | Uint8Array, mtime?: Date) {
      const p = path.join(root, file);
      await mkdir(path.dirname(p), { recursive: true });
      await writeFile(p, content);
      if (mtime) await utimes(p, mtime, mtime);
    },
    append: (file: string, content: string) => appendFile(path.join(root, file), content),
    remove: (file: string) => rm(path.join(root, file), { force: true }),
  };
}

// ---- FTP

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const lsLine = (name: string, size: number, dir: boolean, m: Date) =>
  `${dir ? "d" : "-"}rw-r--r-- 1 owner group ${String(size).padStart(10)} ${MONTHS[m.getUTCMonth()]} ${String(m.getUTCDate()).padStart(2, "0")} ${String(m.getUTCHours()).padStart(2, "0")}:${String(m.getUTCMinutes()).padStart(2, "0")} ${name}`;
const mdtm = (d: Date) => d.toISOString().replace(/[-:T]/g, "").slice(0, 14);

/** An FTP server over a temporary folder: one user, plain FTP, passive mode. */
/** `pasvHost`: the address PASV names (comma separated, as the protocol writes it); a client must use the control host's. */
export async function ftpServer(user = "feed", password = "secret", o: { pasvHost?: string; renameOver?: boolean } = {}): Promise<TestServer> {
  const root = await folder();
  let drop = 0, opened = 0;
  const sockets = new Set<Socket>();
  const server: NetServer = createServer((ctl) => {
    opened += 1;
    sockets.add(ctl);
    ctl.on("close", () => sockets.delete(ctl));
    ctl.on("error", () => {});
    if (drop > 0) { drop -= 1; ctl.destroy(); return; }
    let cwd = "/", typedUser = "", authed = false;
    let data: Promise<Socket> | null = null;
    const reply = (s: string) => ctl.write(`${s}\r\n`);
    const passive = (): Promise<number> => new Promise((ok) => {
      const ds = createServer();
      data = new Promise<Socket>((got) => ds.once("connection", (s) => { s.on("error", () => {}); ds.close(); got(s); }));
      ds.listen(0, "127.0.0.1", () => ok((ds.address() as { port: number }).port));
    });
    reply("220 test server");
    let buf = "";
    let renameFrom: string | null = null;
    ctl.on("data", async (chunk) => {
      buf += chunk.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const sp = line.indexOf(" ");
        const cmd = (sp < 0 ? line : line.slice(0, sp)).toUpperCase();
        const arg = sp < 0 ? "" : line.slice(sp + 1);
        if (cmd === "USER") { typedUser = arg; reply("331 password"); continue; }
        if (cmd === "PASS") { authed = typedUser === user && arg === password; reply(authed ? "230 in" : "530 Login incorrect."); continue; }
        if (cmd === "QUIT") { reply("221 bye"); ctl.end(); continue; }
        if (cmd === "FEAT") { ctl.write("211-Features:\r\n SIZE\r\n MDTM\r\n EPSV\r\n PASV\r\n UTF8\r\n211 End\r\n"); continue; }
        if (!authed) { reply("530 Please login."); continue; }
        if (["OPTS", "TYPE", "STRU", "MODE", "NOOP"].includes(cmd)) { reply("200 ok"); continue; }
        if (cmd === "SYST") { reply("215 UNIX Type: L8"); continue; }
        if (cmd === "PWD") { reply(`257 "${cwd}"`); continue; }
        if (cmd === "CWD") { cwd = path.posix.normalize(arg.startsWith("/") ? arg : path.posix.join(cwd, arg)); reply("250 ok"); continue; }
        if (cmd === "EPSV") { const p = await passive(); reply(`229 Entering Extended Passive Mode (|||${p}|)`); continue; }
        if (cmd === "PASV") { const p = await passive(); reply(`227 Entering Passive Mode (${o.pasvHost ?? "127,0,0,1"},${p >> 8},${p & 255})`); continue; }
        const target = inside(root, cwd, arg.replace(/^-a\s*/, "") || ".");
        const st = target ? await stat(target).catch(() => null) : null;
        if (cmd === "SIZE") { reply(st?.isFile() ? `213 ${st.size}` : "550 No such file."); continue; }
        if (cmd === "MDTM") { reply(st?.isFile() ? `213 ${mdtm(st.mtime)}` : "550 No such file."); continue; }
        if (cmd === "STOR") {
          const ds = data;
          data = null;
          const dirOk = target ? (await stat(path.dirname(target)).catch(() => null))?.isDirectory() : false;
          if (!ds || !target || !dirOk) { (await ds)?.destroy(); reply("550 No such directory."); continue; }
          const s = await ds;
          reply("150 Ok to send data.");
          const parts: Buffer[] = [];
          s.on("data", (b: Buffer) => parts.push(b));
          await new Promise((r) => s.once("close", r));
          await writeFile(target, Buffer.concat(parts));
          reply("226 Transfer complete.");
          continue;
        }
        if (cmd === "RNFR") { renameFrom = st ? target : null; reply(st ? "350 Ready for RNTO." : "550 No such file."); continue; }
        if (cmd === "RNTO") {
          if (!renameFrom || !target || (st && o.renameOver === false)) { reply("550 Rename failed."); continue; }
          await rename(renameFrom, target);
          renameFrom = null;
          reply("250 Rename successful.");
          continue;
        }
        if (cmd === "DELE") { if (st?.isFile()) { await rm(target!); reply("250 Deleted."); } else reply("550 No such file."); continue; }
        if (cmd === "LIST" || cmd === "RETR") {
          const ds = data;
          data = null;
          if (!ds || !st || (cmd === "LIST" ? !st.isDirectory() : !st.isFile())) { (await ds)?.destroy(); reply("550 No such file or directory."); continue; }
          const s = await ds;
          reply(cmd === "LIST" ? "150 Here comes the listing." : "150 Opening BINARY mode data connection.");
          if (cmd === "LIST") {
            const lines: string[] = [];
            for (const e of await readdir(target!, { withFileTypes: true })) {
              const es = await stat(path.join(target!, e.name));
              lines.push(lsLine(e.name, es.size, e.isDirectory(), es.mtime));
            }
            s.end(lines.map((l) => `${l}\r\n`).join(""));
          } else {
            s.end(await readFile(target!));
          }
          await new Promise((r) => s.once("close", r));
          reply("226 Transfer complete.");
          continue;
        }
        reply("502 Command not implemented.");
      }
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  return {
    port: (server.address() as { port: number }).port, root, ...files(root),
    dropFirst: (n) => { drop = n; }, connections: () => opened,
    close: async () => { for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); await rm(root, { recursive: true, force: true }); },
  };
}

// ---- SFTP

const OK = 0, EOF = 1, NO_SUCH_FILE = 2, FAILURE = 4;

/** An SFTP server over a temporary folder: one user, a password or `publicKey`; its host key's fingerprint as `hostKey`. */
export async function sftpServer(o: { user?: string; password?: string; publicKey?: string; hostKey?: string; renameOver?: boolean } = {}): Promise<TestServer & { hostKey: string; hostPrivate: string }> {
  const root = await folder();
  const user = o.user ?? "feed", password = o.password ?? "secret";
  const host = o.hostKey ?? (utils.generateKeyPairSync("ed25519").private as string);
  const parsedHost = utils.parseKey(host);
  if (parsedHost instanceof Error) throw parsedHost;
  const hostKey = fingerprintOf(parsedHost.getPublicSSH());
  const allowed = o.publicKey ? utils.parseKey(o.publicKey) : null;
  let drop = 0, opened = 0;
  const sockets = new Set<Socket>();
  const ssh = new SshServer({ hostKeys: [host] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      if (ctx.username !== user) return ctx.reject();
      if (ctx.method === "password" && ctx.password === password) return ctx.accept();
      if (ctx.method === "publickey" && allowed && !(allowed instanceof Error) && ctx.key.algo === allowed.type && ctx.key.data.equals(allowed.getPublicSSH())) {
        if (!ctx.signature) return ctx.accept();
        return allowed.verify(ctx.blob!, ctx.signature, ctx.hashAlgo) === true ? ctx.accept() : ctx.reject();
      }
      ctx.reject(["password", "publickey"]);
    });
    client.on("ready", () => client.on("session", (accept) => accept().on("sftp", (acceptSftp) => {
      const sftp = acceptSftp();
      const handles = new Map<number, { kind: "dir"; path: string; done: boolean } | { kind: "file"; path: string }>();
      let next = 0;
      const handle = (h: Buffer) => handles.get(h.readUInt32BE(0));
      const newHandle = (v: { kind: "dir"; path: string; done: boolean } | { kind: "file"; path: string }) => {
        const n = next++;
        handles.set(n, v);
        const b = Buffer.alloc(4);
        b.writeUInt32BE(n);
        return b;
      };
      const attrsOf = (st: import("node:fs").Stats) => ({ mode: st.isDirectory() ? 0o040755 : 0o100644, uid: 0, gid: 0, size: Number(st.size), atime: Math.floor(Number(st.atimeMs) / 1000), mtime: Math.floor(Number(st.mtimeMs) / 1000) });
      sftp.on("REALPATH", (id, p) => sftp.name(id, [{ filename: path.posix.normalize(p.startsWith("/") ? p : `/${p}`), longname: "", attrs: {} as never }]));
      const onStat = async (id: number, p: string) => {
        const t = inside(root, "/", p);
        const st = t ? await stat(t).catch(() => null) : null;
        if (!st) return sftp.status(id, NO_SUCH_FILE);
        sftp.attrs(id, attrsOf(st));
      };
      sftp.on("STAT", onStat);
      sftp.on("LSTAT", onStat);
      sftp.on("OPENDIR", async (id, p) => {
        const t = inside(root, "/", p);
        const st = t ? await stat(t).catch(() => null) : null;
        if (!st?.isDirectory()) return sftp.status(id, NO_SUCH_FILE);
        sftp.handle(id, newHandle({ kind: "dir", path: t!, done: false }));
      });
      sftp.on("READDIR", async (id, h) => {
        const d = handle(h);
        if (!d || d.kind !== "dir") return sftp.status(id, FAILURE);
        if (d.done) return sftp.status(id, EOF);
        d.done = true;
        const names = [];
        for (const e of await readdir(d.path)) names.push({ filename: e, longname: e, attrs: attrsOf(await stat(path.join(d.path, e))) });
        sftp.name(id, names);
      });
      sftp.on("OPEN", async (id, p, flags) => {
        const t = inside(root, "/", p);
        // opened for writing (an upload): the file is made empty in a folder that exists
        if (flags & 0x02) {
          const dirOk = t ? (await stat(path.dirname(t)).catch(() => null))?.isDirectory() : false;
          if (!t || !dirOk) return sftp.status(id, NO_SUCH_FILE);
          await writeFile(t, "");
          return sftp.handle(id, newHandle({ kind: "file", path: t }));
        }
        const st = t ? await stat(t).catch(() => null) : null;
        if (!st?.isFile()) return sftp.status(id, NO_SUCH_FILE);
        sftp.handle(id, newHandle({ kind: "file", path: t! }));
      });
      sftp.on("FSTAT", async (id, h) => {
        const f = handle(h);
        if (!f) return sftp.status(id, FAILURE);
        sftp.attrs(id, attrsOf(await stat(f.path)));
      });
      sftp.on("READ", async (id, h, offset, length) => {
        const f = handle(h);
        if (!f || f.kind !== "file") return sftp.status(id, FAILURE);
        const all = await readFile(f.path);
        if (offset >= all.length) return sftp.status(id, EOF);
        sftp.data(id, all.subarray(offset, offset + length));
      });
      sftp.on("WRITE", async (id, h, offset, data) => {
        const f = handle(h);
        if (!f || f.kind !== "file") return sftp.status(id, FAILURE);
        const fh = await open(f.path, "r+");
        try { await fh.write(data, 0, data.length, offset); } finally { await fh.close(); }
        sftp.status(id, OK);
      });
      sftp.on("FSETSTAT", (id) => sftp.status(id, OK));
      sftp.on("SETSTAT", (id) => sftp.status(id, OK));
      sftp.on("RENAME", async (id, from, to) => {
        const [a, b] = [inside(root, "/", from), inside(root, "/", to)];
        if (!a || !b || !(await stat(a).catch(() => null))) return sftp.status(id, NO_SUCH_FILE);
        if (o.renameOver === false && (await stat(b).catch(() => null))) return sftp.status(id, FAILURE);
        await rename(a, b);
        sftp.status(id, OK);
      });
      sftp.on("REMOVE", async (id, p) => {
        const t = inside(root, "/", p);
        if (!t || !(await stat(t).catch(() => null))?.isFile()) return sftp.status(id, NO_SUCH_FILE);
        await rm(t);
        sftp.status(id, OK);
      });
      sftp.on("CLOSE", (id, h) => { handles.delete(h.readUInt32BE(0)); sftp.status(id, OK); });
    })));
  });
  const server = createServer((socket) => {
    opened += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    if (drop > 0) { drop -= 1; socket.destroy(); return; }
    (ssh as unknown as { injectSocket(s: Socket): void }).injectSocket(socket);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", () => ok()));
  return {
    port: (server.address() as { port: number }).port, root, hostKey, hostPrivate: host, ...files(root),
    dropFirst: (n) => { drop = n; }, connections: () => opened,
    close: async () => { for (const s of sockets) s.destroy(); await new Promise((r) => server.close(r)); await rm(root, { recursive: true, force: true }); },
  };
}

/** A new SSH key pair (OpenSSH private key, public key line). */
export function keyPair(): { privateKey: string; publicKey: string } {
  const k = utils.generateKeyPairSync("ed25519");
  return { privateKey: k.private as string, publicKey: k.public as string };
}
