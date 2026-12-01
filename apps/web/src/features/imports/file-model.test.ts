import { describe, expect, it } from "vitest";
import type { ImportFileFeedSpec } from "@starterkit/shared/contracts/imports";
import { billerFileParts } from "@starterkit/shared/import-files";
import {
  columnsFromDetect, connectionBody, connectionDirty, connectionDraftOf, connectionProblems, dueDayText, fileSpecWith, invalidNames, locationExample, locationOf, locationProblems, lookAt, readProblems, testBody, typedConnection, withEngine,
} from "./file-model";
import { billerLayout, EMPTY_DRAFT, FILE_CARD, fileDraftOf, fileDrafted, fileSaved, fileSpecWithDraft, validateDraft } from "./table-model";

describe("the server form", () => {
  const typed = { ...connectionDraftOf(), host: "sftp.biller.co.id", user: "mega", password: "pw" };
  it("a new server starts as SFTP on 22; the engine's default port follows the engine; FTP signs in with a password, SFTP has no TLS switch", () => {
    expect([connectionDraftOf().engine, connectionDraftOf().port]).toEqual(["sftp", "22"]);
    const ftp = withEngine({ ...typed, auth: "key", hostKey: "SHA256:x" }, "ftp");
    expect([ftp.port, ftp.auth, ftp.hostKey]).toEqual(["21", "password", null]);
    expect(withEngine({ ...typed, port: "2222" }, "ftp").port).toBe("2222");
  });

  it("checks in the API's words: a secret for a first save, a host key confirmed for SFTP (not for a test)", () => {
    expect(connectionProblems({ ...typed, password: "" }, { stored: false }).password).toBe("Enter the password.");
    expect(connectionProblems({ ...typed, password: "" }, { stored: true }).password).toBeUndefined();
    expect(connectionProblems(typed, { stored: false }).hostKey).toBeDefined();
    expect(connectionProblems(typed, { stored: false, test: true })).toEqual({});
    expect(connectionProblems({ ...typed, port: "70000", timeout: "0", auth: "key", privateKey: "nope" }, { stored: false, test: true })).toMatchObject({ port: expect.any(String), timeout: expect.any(String), privateKey: expect.any(String) });
  });

  it("sends a secret only when typed (else the stored one stays); TLS only for FTP", () => {
    expect(connectionBody({ ...typed, hostKey: "SHA256:k" })).toEqual({ engine: "sftp", host: "sftp.biller.co.id", port: 22, user: "mega", tls: false, auth: "password", connectTimeoutSeconds: 15, password: "pw", hostKey: "SHA256:k" });
    expect("password" in typedConnection({ ...typed, password: "" })).toBe(false);
    expect(connectionBody({ ...withEngine(typed, "ftp"), tls: true }).tls).toBe(true);
  });

  it("is dirty when a field or a secret is typed, not for the secret field left empty", () => {
    const saved = { id: "c", feedId: "f", engine: "ftp" as const, host: "h", port: 21, user: "u", tls: true, auth: "password" as const, connectTimeoutSeconds: 15, hostKey: null, updatedAt: "" };
    expect(connectionDirty(connectionDraftOf(saved), saved)).toBe(false);
    expect(connectionDirty({ ...connectionDraftOf(saved), password: "x" }, saved)).toBe(true);
    expect(connectionDirty({ ...connectionDraftOf(saved), tls: false }, saved)).toBe(true);
  });
});

describe("the location and the reading", () => {
  it("a path's problems and the example of a File date (the date in the file's name, no offset)", () => {
    expect(locationProblems({ path: "/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt", ready: "60" })).toEqual({});
    expect(locationProblems({ path: "/out*/x", ready: "-1" })).toMatchObject({ path: expect.any(String), ready: expect.any(String) });
    expect(locationExample({ path: "CXRM010_MD{ddMMyyyy}*.TXT" }, "2026-10-04")).toBe("File date 4 Oct 2026 → CXRM010_MD04102026*.TXT");
    expect(locationOf({ path: " /a/{yyMMdd}.txt ", ready: "0" })).toEqual({ path: "/a/{yyMMdd}.txt", readySeconds: 0 });
    expect(dueDayText(1)).toBe("the next day");
    expect(dueDayText(3)).toBe("3 days later");
  });

  it("names the summary flags: empty, repeated, a quote", () => {
    expect([...invalidNames(["a", "", "a", 'b"', "c"])]).toEqual([1, 2, 3]);
  });

  it("detected column names become names a mapping reads: trimmed, each once, col_NN when empty", () => {
    expect(columnsFromDetect([" Ref ID ", "", "Ref ID", "AMT"])).toEqual(["Ref ID", "col_02", "Ref ID_3", "AMT"]);
  });

  it("a reading needs columns, as many as fixed-width positions", () => {
    expect(readProblems(null).format).toBeDefined();
    expect(readProblems({ format: { kind: "fixed_width", encoding: "utf-8", header: false, columns: [{ start: 1, length: 2 }] }, columns: ["a", "b"] }).columns).toBeDefined();
    expect(readProblems(billerFileParts("kai").read)).toEqual({});
  });
});

describe("a file feed's table and mapping", () => {
  const p = billerFileParts("kai");
  const spec: ImportFileFeedSpec = { kind: "file", historySource: p.historySource, startDate: p.startDate, due: p.due, location: p.location, read: p.read, table: p.table, mapping: p.mapping };
  it("reads back and saves the one mapping unchanged", () => {
    const d = fileDraftOf(spec);
    expect(fileDrafted(d)).toEqual(fileSaved(spec));
    expect(fileSpecWithDraft(spec, d)).toEqual(spec);
    // no table defined: neither table nor mapping is saved; the location and the reading stay
    const none = fileSpecWithDraft(spec, EMPTY_DRAFT);
    expect(["table" in none, "mapping" in none, none.location, none.read]).toEqual([false, false, p.location, p.read]);
    expect(fileSpecWith(none, { location: null })).not.toHaveProperty("location");
  });

  it("a biller's layout is import-biller's table, mapping and dedupe key; a file table may be any stg_<name>", () => {
    const d = billerLayout(EMPTY_DRAFT, "garuda");
    expect(d.name).toBe("stg_garuda_biller");
    expect(d.rows.map((r) => [r.name, r.exprs[FILE_CARD.id]])[4]).toEqual(["amount", "digits_amount(trimmed(row.col_05), 0)"]);
    expect(d.dedupe.length).toBe(4);
    expect(validateDraft(d, [FILE_CARD], "file")).toEqual({});
    expect(validateDraft(d, [FILE_CARD]).name).toBeDefined(); // a host feed's must end in _host
  });
});

describe("testBody", () => {
  it("sends a saved location's path only: the test route refuses readySeconds", () => {
    const d = connectionDraftOf(null);
    const b = testBody(d, { path: "/x/{yyyyMMdd}/a.txt", readySeconds: 60 } as never, "2026-11-29");
    expect(b.location).toEqual({ path: "/x/{yyyyMMdd}/a.txt" });
    expect(b.date).toBe("2026-11-29");
    expect("location" in testBody(d, null, "2026-11-29")).toBe(false);
  });
});

describe("lookAt", () => {
  it("keeps a location's path only, as the detect route takes it (a stage 1 offset is dropped too)", () => {
    expect(lookAt({ path: "/a/{yyyyMMdd}.txt", offsetDays: 1, readySeconds: 60 } as never)).toEqual({ path: "/a/{yyyyMMdd}.txt" });
  });
});
