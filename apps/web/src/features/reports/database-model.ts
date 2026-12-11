// A report database (DEC-072 stage 4) as a form, pure: its values, their checks as the API's contract makes them, and
// the bodies of its save and its test. The password is typed once; a change keeps it for the same server only.
import type { ReportDatabaseBody, ReportDatabaseDto, ReportDatabaseTestBody } from "@starterkit/shared/contracts/reports";
import type { LookupEngine } from "@starterkit/shared/lookups";
import { REPORT_NAME_MAX } from "@starterkit/shared/reports";

export const DB_ENGINE_LABEL: Record<LookupEngine, string> = { postgres: "PostgreSQL", mssql: "SQL Server" };
export const DB_PORT: Record<LookupEngine, number> = { postgres: 5432, mssql: 1433 };
export type DatabaseDraft = { name: string; engine: LookupEngine; host: string; port: string; database: string; user: string; password: string; tls: boolean; connectTimeoutSeconds: string };
export type DatabaseErrors = Partial<Record<"name" | "host" | "port" | "database" | "user" | "password" | "connectTimeoutSeconds", string>>;

/** A new database starts on PostgreSQL with TLS on; a saved one opens as it is, its password never shown. */
export const databaseDraftOf = (d?: ReportDatabaseDto | null): DatabaseDraft => ({
  name: d?.name ?? "", engine: d?.engine ?? "postgres", host: d?.server?.host ?? "", port: String(d?.server?.port ?? DB_PORT[d?.engine ?? "postgres"]),
  database: d?.server?.database ?? "", user: d?.server?.user ?? "", password: "", tls: d?.options.tls ?? true, connectTimeoutSeconds: String(d?.options.connectTimeoutSeconds ?? 15),
});
/** Another engine moves the port along while it is still the engine's usual one. */
export const withEngine = (d: DatabaseDraft, engine: LookupEngine): DatabaseDraft => ({ ...d, engine, port: d.port === String(DB_PORT[d.engine]) ? String(DB_PORT[engine]) : d.port });
/** Whether the saved password serves the draft: the same engine, server, database and user. */
export const passwordKept = (d: DatabaseDraft, saved: ReportDatabaseDto | null | undefined): boolean =>
  !!saved?.server && saved.engine === d.engine && saved.server.host === d.host.trim() && String(saved.server.port) === d.port.trim() && saved.server.database === d.database.trim() && saved.server.user === d.user.trim();

const whole = (s: string, min: number, max: number) => /^\d+$/.test(s.trim()) && Number(s) >= min && Number(s) <= max;
export function databaseProblems(d: DatabaseDraft, o: { stored: boolean; test?: boolean }): DatabaseErrors {
  const e: DatabaseErrors = {};
  if (!o.test && !d.name.trim()) e.name = "Name the database.";
  else if (d.name.trim().length > REPORT_NAME_MAX) e.name = `Keep the name under ${REPORT_NAME_MAX + 1} characters.`;
  if (!d.host.trim()) e.host = "Enter the server's name or address.";
  if (!whole(d.port, 1, 65535)) e.port = "Enter a port from 1 to 65535.";
  if (!d.database.trim()) e.database = "Enter the database.";
  if (!d.user.trim()) e.user = "Enter the user.";
  if (!d.password && !o.stored) e.password = "Enter the password.";
  if (!whole(d.connectTimeoutSeconds, 1, 60)) e.connectTimeoutSeconds = "Enter 1 to 60 seconds.";
  return e;
}

const fields = (d: DatabaseDraft) => ({
  engine: d.engine, host: d.host.trim(), port: Number(d.port), database: d.database.trim(), user: d.user.trim(),
  ...(d.password ? { password: d.password } : {}), options: { tls: d.tls, connectTimeoutSeconds: Number(d.connectTimeoutSeconds) },
});
export const databaseBody = (d: DatabaseDraft): ReportDatabaseBody => ({ name: d.name.trim(), ...fields(d) });
/** A test of the server as typed: `id` lets the saved password serve when none is typed. */
export const databaseTestBody = (d: DatabaseDraft, id: string | undefined): ReportDatabaseTestBody => ({ ...(id ? { id } : {}), ...fields(d) });
