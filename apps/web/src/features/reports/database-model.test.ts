import { describe, expect, it } from "vitest";
import type { ReportDatabaseDto } from "@starterkit/shared/contracts/reports";
import { databaseBody, databaseDraftOf, databaseProblems, databaseTestBody, passwordKept, withEngine } from "./database-model";

const saved: ReportDatabaseDto = { id: "D", name: "DWH", engine: "mssql", options: { tls: true, connectTimeoutSeconds: 15 }, server: { host: "dwh.local", port: 1433, database: "DWH", user: "recon_ro" }, designs: 1, updatedAt: "2026-12-11T00:00:00Z" };

describe("a report database as a form", () => {
  it("a new one needs its name, server, database, user and password; a test needs no name", () => {
    const d = databaseDraftOf();
    expect(d).toMatchObject({ engine: "postgres", port: "5432", tls: true });
    expect(databaseProblems(d, { stored: false })).toEqual({ name: "Name the database.", host: "Enter the server's name or address.", database: "Enter the database.", user: "Enter the user.", password: "Enter the password." });
    expect(databaseProblems({ ...d, host: "h", database: "d", user: "u", password: "p" }, { stored: false, test: true })).toEqual({});
    expect(databaseProblems({ ...d, port: "70000", connectTimeoutSeconds: "0" }, { stored: true, test: true })).toMatchObject({ port: "Enter a port from 1 to 65535.", connectTimeoutSeconds: "Enter 1 to 60 seconds." });
  });
  it("the saved password is kept for the same engine, server, database and user only; the engine moves a usual port along", () => {
    const d = databaseDraftOf(saved);
    expect(passwordKept(d, saved)).toBe(true);
    expect(databaseProblems(d, { stored: true })).toEqual({});
    expect(passwordKept({ ...d, database: "OTHER" }, saved)).toBe(false);
    expect(passwordKept(d, { ...saved, server: undefined })).toBe(false);
    expect(withEngine(d, "postgres").port).toBe("5432");
    expect(withEngine({ ...d, port: "14330" }, "postgres").port).toBe("14330");
  });
  it("the bodies: the password only when typed, the saved id on a test", () => {
    const d = databaseDraftOf(saved);
    expect(databaseBody(d)).toEqual({ name: "DWH", engine: "mssql", host: "dwh.local", port: 1433, database: "DWH", user: "recon_ro", options: { tls: true, connectTimeoutSeconds: 15 } });
    expect(databaseBody({ ...d, password: "x" }).password).toBe("x");
    expect(databaseTestBody(d, "D")).toMatchObject({ id: "D", host: "dwh.local" });
    expect("name" in databaseTestBody(d, undefined)).toBe(false);
  });
});
