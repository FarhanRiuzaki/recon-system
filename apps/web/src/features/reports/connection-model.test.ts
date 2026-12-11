import { describe, expect, it } from "vitest";
import type { ReportDestinationDto } from "@starterkit/shared/contracts/reports";
import { destinationBody, destinationDraftOf, destinationProblems, destinationTestBody, secretKept } from "./connection-model";

const saved: ReportDestinationDto = { id: "D", name: "Bank", engine: "sftp", host: "sftp.bank.co.id", port: 22, user: "recon", tls: false, auth: "password", connectTimeoutSeconds: 15, hostKey: "SHA256:abc", reports: 1, updatedAt: "2026-12-11T00:00:00Z" };

describe("a report connection as a form", () => {
  it("a new one needs a name, the server, its secret and, for SFTP, the confirmed host key; a test needs neither name nor key", () => {
    const d = destinationDraftOf();
    expect(destinationProblems(d, { stored: false })).toMatchObject({ name: "Name the connection.", host: "Enter the server's name or address.", password: "Enter the password.", hostKey: "Test the connection and confirm the server's host key." });
    const typed = { name: "", server: { ...d.server, host: "h", user: "u", password: "p" } };
    expect(destinationProblems(typed, { stored: false, test: true })).toEqual({});
  });
  it("the saved secret is kept only for the same server, user and sign-in", () => {
    const d = destinationDraftOf(saved);
    expect(secretKept(d, saved)).toBe(true);
    expect(destinationProblems(d, { stored: true })).toEqual({});
    expect(secretKept({ ...d, server: { ...d.server, user: "other" } }, saved)).toBe(false);
    expect(secretKept({ ...d, server: { ...d.server, auth: "key" } }, saved)).toBe(false);
    expect(secretKept(d, null)).toBe(false);
  });
  it("the bodies: a secret only when typed, the host key only for SFTP, the saved id and the folder on a test", () => {
    const d = destinationDraftOf(saved);
    expect(destinationBody(d)).toEqual({ name: "Bank", engine: "sftp", host: "sftp.bank.co.id", port: 22, user: "recon", tls: false, auth: "password", connectTimeoutSeconds: 15, hostKey: "SHA256:abc" });
    expect(destinationBody({ ...d, server: { ...d.server, password: "x" } }).password).toBe("x");
    expect(destinationTestBody(d, "D", "out")).toMatchObject({ id: "D", hostKey: "SHA256:abc", folder: "out" });
    const ftp = { ...d, server: { ...d.server, engine: "ftp" as const, hostKey: null } };
    expect(destinationBody(ftp).hostKey).toBeNull();
    expect("hostKey" in destinationTestBody(ftp, undefined)).toBe(false);
  });
});
