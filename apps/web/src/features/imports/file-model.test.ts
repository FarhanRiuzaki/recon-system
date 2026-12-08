import { describe, expect, it } from "vitest";
import type { ImportFileFeedSpec } from "@starterkit/shared/contracts/imports";
import { billerFileParts } from "@starterkit/shared/import-files";
import {
  columnsFromDetect, connectionBody, connectionDirty, connectionDraftOf, connectionProblems, dueDayText, fileSpecWith, invalidNames, LOCATION_DEFAULT, locationDraftOf, locationExample, locationOf, locationProblems, lookAt,
  keepsReading, memberExample, namesAfter, newRuleDraft, rowRulesOf, ruleDraftOf, ruleDraftProblem, ruleOfDraft, savedRowRules, splitValues, withRuleColumn, readProblems, testBody, typedConnection, withEngine, zipPasswordProblem,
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
    const saved = { id: "c", feedId: "f", engine: "ftp" as const, host: "h", port: 21, user: "u", tls: true, auth: "password" as const, connectTimeoutSeconds: 15, hostKey: null, zipPassword: false, updatedAt: "" };
    expect(connectionDirty(connectionDraftOf(saved), saved)).toBe(false);
    expect(connectionDirty({ ...connectionDraftOf(saved), password: "x" }, saved)).toBe(true);
    expect(connectionDirty({ ...connectionDraftOf(saved), tls: false }, saved)).toBe(true);
    expect(connectionDirty({ ...connectionDraftOf(saved), zipPassword: "z" }, saved)).toBe(true);
  });

  it("a zip password goes only when typed", () => {
    expect("zipPassword" in connectionBody(typed)).toBe(false);
    expect(connectionBody({ ...typed, zipPassword: "z" }).zipPassword).toBe("z");
    expect(typedConnection({ ...typed, zipPassword: "z" }).zipPassword).toBe("z");
  });
});

describe("the location and the reading", () => {
  it("a path's problems and the example of a File date (the date in the file's name, no offset)", () => {
    expect(locationProblems({ ...LOCATION_DEFAULT, path: "/{yyyyMMdd}/MEGA_KAI_{yyyyMMdd}.txt", ready: "60" })).toEqual({});
    expect(locationProblems({ ...LOCATION_DEFAULT, path: "/out*/x", ready: "-1" })).toMatchObject({ path: expect.any(String), ready: expect.any(String) });
    expect(locationExample({ path: "CXRM010_MD{ddMMyyyy}*.TXT" }, "2026-10-04")).toBe("File date 4 Oct 2026 → CXRM010_MD04102026*.TXT");
    expect(locationOf({ ...LOCATION_DEFAULT, path: " /a/{yyMMdd}.txt ", ready: "0" })).toEqual({ path: "/a/{yyMMdd}.txt", readySeconds: 0 });
    expect(dueDayText(1)).toBe("the next day");
    expect(dueDayText(0)).toBe("the same day");
  });

  it("a zip package (spec 2026-12-01 §6): its member pattern checked, resolved for a File date, its password asked for once", () => {
    const zip = { ...LOCATION_DEFAULT, path: "/out/{yyyyMMdd}/PKG_{ddMMyyyy}.zip", ready: "0", zip: true, member: "BPJS_{ddMMyyyy}.RTG", take: "all" as const, encrypted: true };
    expect(locationProblems(zip)).toEqual({});
    expect(locationOf(zip)).toEqual({ path: "/out/{yyyyMMdd}/PKG_{ddMMyyyy}.zip", readySeconds: 0, package: { kind: "zip", member: "BPJS_{ddMMyyyy}.RTG", take: "all", encrypted: true } });
    expect(locationDraftOf(locationOf(zip))).toEqual(zip);
    expect(locationProblems({ ...zip, member: "../x.txt" }).member).toContain("never a path out of it");
    expect(locationProblems({ ...zip, member: "" }).member).toBe("Enter the name of the member the feed reads.");
    expect(memberExample(zip, "2026-11-30")).toBe("File date 30 Nov 2026 → BPJS_30112026.RTG");
    expect(zipPasswordProblem(zip, "", false)).toBe("Enter the zip's password, or say it has none.");
    expect(zipPasswordProblem(zip, "", true)).toBeNull();
    expect(zipPasswordProblem({ ...zip, encrypted: false }, "", false)).toBeNull();
    expect(lookAt(locationOf(zip))).toEqual({ path: zip.path, package: { kind: "zip", member: "BPJS_{ddMMyyyy}.RTG", take: "all", encrypted: true } });
    expect(dueDayText(3)).toBe("3 days later");
  });

  it("names the summary flags: empty, repeated, a quote", () => {
    expect([...invalidNames(["a", "", "a", 'b"', "c"])]).toEqual([0, 1, 2, 3]); // both columns named a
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

describe("the columns' names as the reading changes", () => {
  const fixed = (starts: number[], width = 12) => ({
    kind: "fixed_width" as const, encoding: "utf-8" as const, header: false, columns: starts.map((st, i) => ({ start: st, length: (starts[i + 1] ?? width + 1) - st })),
  });
  const delimited = { kind: "delimited" as const, delimiter: "|", quote: null, header: false, encoding: "utf-8" as const };

  it("a column start added or removed: each column keeps the name of the one starting where it starts, a new one is col_NN", () => {
    expect(namesAfter(fixed([1, 5]), ["card", "amount"], fixed([1, 5, 9]))).toEqual(["card", "amount", "col_03"]);
    expect(namesAfter(fixed([1, 5, 9]), ["card", "amount", "fee"], fixed([1, 9]))).toEqual(["card", "fee"]);
    expect(namesAfter(fixed([1, 9]), ["card", "col_02"], fixed([1, 5, 9]))).toEqual(["card", "col_02_2", "col_02"]);
    // fixed length set from a delimited reading: the names in order; a delimited one keeps them (counted on the next sample)
    expect(namesAfter(delimited, ["a", "b", "c"], fixed([1]))).toEqual(["a"]);
    expect(namesAfter(fixed([1, 5]), ["a", "b"], delimited)).toEqual(["a", "b"]);
  });

  it("another sample keeps the reading when detection reads it alike; else its proposal replaces it", () => {
    const read = { format: delimited, columns: ["card", "amount"] };
    expect(keepsReading(read, delimited, 2)).toBe(true);
    expect(keepsReading(read, delimited, 3)).toBe(false);
    expect(keepsReading(read, { ...delimited, delimiter: ";" }, 2)).toBe(false);
    expect(keepsReading(null, delimited, 2)).toBe(false);
    // a fixed-length reading keeps its hand-set column starts on a sample detection cuts otherwise
    expect(keepsReading({ format: fixed([1, 5, 9]), columns: ["a", "b", "c"] }, fixed([1, 9]), 2)).toBe(true);
    expect(keepsReading({ format: fixed([1, 5, 9]), columns: ["a", "b", "c"] }, { ...fixed([1, 9]), header: true }, 2)).toBe(false);
  });
});

describe("rows to load (owner, 8 Dec)", () => {
  const cols = [{ name: "tran_cde", kind: "text" as const }, { name: "amt", kind: "number" as const }, { name: "card", kind: "text" as const }];
  it("a list's values are split on commas, semicolons and new lines, trimmed; between keeps its two", () => {
    expect(splitValues(" 512345, 47843910\n411111 ; ")).toEqual(["512345", "47843910", "411111"]);
    expect(ruleOfDraft({ column: "card", when: "starts_with", text: "512345,\n47843910", to: "" })).toEqual({ column: "card", when: "starts_with", values: ["512345", "47843910"] });
    expect(ruleOfDraft({ column: "amt", when: "between", text: " 1000 ", to: "5000" })).toEqual({ column: "amt", when: "between", values: ["1000", "5000"] });
    expect(ruleOfDraft({ column: "card", when: "empty", text: "x", to: "" })).toEqual({ column: "card", when: "empty" });
  });
  it("a saved rule reads back as it was typed and saves the same", () => {
    const rules = { keepOnly: [{ column: "tran_cde", when: "in" as const, values: ["1005", "1006"] }], leaveOut: [{ column: "amt", when: "between" as const, values: ["1", "9"] }] };
    expect(ruleDraftOf(rules.keepOnly[0]!).text).toBe("1005, 1006");
    expect(savedRowRules(rules)).toEqual(rules);
    expect(rowRulesOf([], [])).toEqual({});
  });
  it("problems: a column taken out of the table, a value that doesn't fit", () => {
    expect(ruleDraftProblem({ column: "gone", when: "empty", text: "", to: "" }, cols)).toBe("gone isn't a column of the table any more: choose another column or remove the rule.");
    expect(ruleDraftProblem({ column: "amt", when: "gte", text: "abc", to: "" }, cols)).toBe("amt: abc isn't a number.");
    expect(ruleDraftProblem({ column: "tran_cde", when: "in", text: "", to: "" }, cols)).toBe("tran_cde: give at least one value.");
    expect(ruleDraftProblem({ column: "tran_cde", when: "in", text: "1005", to: "" }, cols)).toBeNull();
  });
  it("a new rule and a rule moved to another column keep what fits", () => {
    expect(newRuleDraft(cols[0]!)).toEqual({ column: "tran_cde", when: "in", text: "", to: "" });
    expect(newRuleDraft(cols[1]!).when).toBe("gte");
    expect(withRuleColumn({ column: "amt", when: "between", text: "1", to: "2" }, cols[2]!)).toEqual({ column: "card", when: "in", text: "1", to: "2" });
    expect(withRuleColumn({ column: "tran_cde", when: "empty", text: "", to: "" }, cols[1]!).when).toBe("empty");
  });
});
