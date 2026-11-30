// A stand-in for the DWH's HISTORY_TLHIST in `<test database>_src` (PostgreSQL), with import-host's 20 host-biller
// columns in upper case and their DWH types (numeric(x,0) read back as digits, char padded). importsHooks.connect points
// the imports module at it, so tests run the real connector, SELECT check and parameter binding; no test reaches a DWH.
import type { Connector } from "../../src/modules/ingest";
import { connectorFor } from "../../src/modules/ingest";
import { importsHooks } from "../../src/modules/imports";
import { sourceDb } from "./source-db";

export const TLHIST_COLUMNS = [
  "JULIAN_MIS_DATE", "MIS_DATE", "TLBTCD", "TLBTDT", "TLBJSN", "TLBID", "TLSVBR", "TLBF01", "TLBF04", "TLBF15", "TLBF16",
  "TLBTPN", "TLBDS1", "TLBDS2", "TERR01", "TLTXOK", "TLBDEL", "TLBCOR", "TLBDC1", "RMAPID",
] as const;
const TYPES: Record<(typeof TLHIST_COLUMNS)[number], string> = {
  JULIAN_MIS_DATE: "integer", MIS_DATE: "char(8)", TLBTCD: "numeric(5,0)", TLBTDT: "numeric(6,0)", TLBJSN: "numeric(7,0)", TLBID: "numeric(9,0)",
  TLSVBR: "numeric(5,0)", TLBF01: "numeric(15,0)", TLBF04: "numeric(17,0)", TLBF15: "numeric(19,0)", TLBF16: "numeric(12,0)", TLBTPN: "varchar(60)",
  TLBDS1: "varchar(40)", TLBDS2: "varchar(40)", TERR01: "numeric(4,0)", TLTXOK: "char(1)", TLBDEL: "char(1)", TLBCOR: "char(1)", TLBDC1: "char(1)", RMAPID: "varchar(40)",
};

export type TlhistRow = Partial<Record<(typeof TLHIST_COLUMNS)[number], string | number | null>>;

let source: Awaited<ReturnType<typeof sourceDb>> | undefined;
/**
 * The real importsHooks.connect, kept from the first install: a file that calls fakeDwh() again in each beforeEach
 * would else restore the stand-in it installed before, and the stand-in would leak into the files after it (a host
 * connection test meant to be refused then connected).
 */
let original: typeof importsHooks.connect | undefined;

/**
 * (Re)creates an empty HISTORY_TLHIST in the source test database and points importsHooks.connect at it. One raw
 * connection for the whole test run (a pool per call would pile up past the server's max_connections in a full run).
 */
export async function fakeDwh(): Promise<{ insert: (rows: TlhistRow[]) => Promise<void>; exec: (statement: string) => Promise<unknown>; restore: () => void; connect: () => Connector }> {
  const { sql, secret } = (source ??= await sourceDb());
  await sql.unsafe(`DROP TABLE IF EXISTS "HISTORY_TLHIST"`);
  await sql.unsafe(`CREATE TABLE "HISTORY_TLHIST" (${TLHIST_COLUMNS.map((c) => `"${c}" ${TYPES[c]}`).join(", ")})`);
  const connect = () => connectorFor("postgres", secret, { tls: false, connectTimeoutSeconds: 5, statementTimeoutMs: 10_000 });
  original ??= importsHooks.connect;
  importsHooks.connect = () => connect();
  return {
    connect,
    async insert(rows) {
      for (const r of rows) {
        const cols = Object.keys(r);
        await sql.unsafe(`INSERT INTO "HISTORY_TLHIST" (${cols.map((c) => `"${c}"`).join(", ")}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(", ")})`, Object.values(r));
      }
    },
    /** One statement on the stand-in (a row changed or gone at the source, as a DWH correction is). */
    exec: (statement) => sql.unsafe(statement),
    restore: () => { if (original) importsHooks.connect = original; },
  };
}

/** One host-biller row of KAI on MIS date `julian` (2026307 = 3 Nov 2026), Success unless `more` says otherwise. */
export const kaiRow = (julian: number, more: TlhistRow = {}): TlhistRow => ({
  JULIAN_MIS_DATE: julian, MIS_DATE: "3112026", TLBTCD: 4624, TLBTDT: 31126, TLBJSN: 123, TLBID: 77, TLSVBR: 5, TLBF01: 1234567890, TLBF04: 5000000,
  TLBF15: "6011000011112222", TLBF16: 98765, TLBTPN: "KAI PAY 104655 X", TLBDS1: " ABC123 ", TLBDS2: "CHANNEL ID 6017", TERR01: 0, TLTXOK: "Y",
  TLBDEL: " ", TLBCOR: " ", TLBDC1: "D", RMAPID: "PAY TICKET KAI", ...more,
});

/** The KAI feed's queries for the PostgreSQL stand-in (TOP (1) is SQL Server's; LIMIT here). */
export const KAI_QUERY = `SELECT ${TLHIST_COLUMNS.map((c) => `"${c}"`).join(", ")} FROM "HISTORY_TLHIST" WHERE "JULIAN_MIS_DATE" = :julian_mis_date AND ("TLBTCD" IN (4624, 4625) OR ("TLBTCD" IN (4785, 4788) AND "RMAPID" = 'PAY TICKET KAI'))`;
export const READY_QUERY = `SELECT 1 AS loaded FROM "HISTORY_TLHIST" WHERE "JULIAN_MIS_DATE" = :julian_mis_date LIMIT 1`;
