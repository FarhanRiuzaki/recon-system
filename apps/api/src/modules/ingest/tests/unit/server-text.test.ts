// A query's refusal in the server's own words, sanitised (connectors/server-text.ts, owner 3 Dec 2026): values masked,
// names kept, the credential never, the position told against the person's own query; and per engine, a column that
// doesn't exist as each driver reports it.
import { describe, expect, it } from "bun:test";
import { classify, ConnectorError, withServerText } from "../../connectors/errors";
import { lineIn, noteSent, positionIn, sanitizeServerText, SERVER_TEXT_MAX, serverTextOf } from "../../connectors/server-text";

const t = { connectS: 8, statementS: 8 };
/** An error shaped as `name`'s driver throws it. */
const driverError = (name: string, message: string, props: Record<string, unknown> = {}) => Object.assign(Object.assign(new Error(message), { name }), props);
const pg = (message: string, props: Record<string, unknown> = {}) => driverError("PostgresError", message, { code: "ERR_POSTGRES_SERVER_ERROR", errno: "42703", ...props });

describe("sanitizeServerText", () => {
  it("keeps a name the database quotes and masks a quoted value", () => {
    expect(sanitizeServerText('column "k.tid" does not exist')).toBe('column "k.tid" does not exist');
    expect(sanitizeServerText('Perhaps you meant to reference the column "k.tid".')).toBe('Perhaps you meant to reference the column "k.tid".');
    expect(sanitizeServerText('relation "public.auth_log" does not exist')).toBe('relation "public.auth_log" does not exist');
    expect(sanitizeServerText('syntax error at or near "FORM"')).toBe('syntax error at or near "FORM"');
    expect(sanitizeServerText('invalid input syntax for type integer: "abc"')).toBe('invalid input syntax for type integer: "***"');
    expect(sanitizeServerText('value "99" is out of range for type integer')).toBe('value "***" is out of range for type integer');
    expect(sanitizeServerText("Invalid column name 'tid'.")).toBe("Invalid column name 'tid'.");
    expect(sanitizeServerText("Incorrect syntax near the keyword 'FROM'.")).toBe("Incorrect syntax near the keyword 'FROM'.");
    expect(sanitizeServerText("Conversion failed when converting the varchar value 'Budi Santoso' to data type int.")).toBe("Conversion failed when converting the varchar value '***' to data type int.");
    expect(sanitizeServerText('"S"."TID": invalid identifier')).toBe('"S"."TID": invalid identifier');
    expect(sanitizeServerText("Unknown column 'tid' in 'field list'")).toBe("Unknown column 'tid' in 'field list'");
    expect(sanitizeServerText("Table 'core.txn' doesn't exist")).toBe("Table 'core.txn' doesn't exist");
    // a name-like word after a name's word is still masked when it isn't shaped as a name
    expect(sanitizeServerText("near 'FORM t WHERE x = 1'")).toBe("near '***'");
    // an unterminated quote shows nothing after it
    expect(sanitizeServerText("value 'abc and the rest")).toBe("value '***");
  });

  it("masks digit runs of 6 or more, everywhere, and keeps shorter numbers", () => {
    expect(sanitizeServerText('column "card_4111111111111111" does not exist')).toBe('column "card_***" does not exist');
    expect(sanitizeServerText("division by zero at 12345 and 123456")).toBe("division by zero at 12345 and ***");
  });

  it("masks the connection's host, user and password, and keeps one line of plain spaces", () => {
    const r = { host: "core-db.bank.internal", user: "recon_ro", password: "Pa55-word" };
    expect(sanitizeServerText('permission denied for table "txn"\n  of recon_ro at core-db.bank.internal with Pa55-word', r))
      .toBe('permission denied for table "txn" of *** at *** with ***');
    // a user's name inside another word stays: masked as a whole word only
    expect(sanitizeServerText("column recon_rows does not exist", r)).toBe("column recon_rows does not exist");
  });
});

describe("positionIn and lineIn", () => {
  const query = "SELECT k._k, s.tid FROM :keys k JOIN auth s ON s.ref = k.ref";
  const keys = "(SELECT * FROM (VALUES (1, CAST($1 AS text))) AS v(\"_k\", \"ref\"))";
  const sent = `SELECT "_k"::text AS "_k" FROM (${query.replace(":keys", keys)}) q`;

  it("tells a position of the SQL sent against the person's query, across a bound parameter", () => {
    expect(positionIn(sent, query, sent.indexOf("s.tid") + 1)).toBe(query.indexOf("s.tid") + 1);
    expect(positionIn(sent, query, sent.indexOf("s.ref") + 1)).toBe(query.indexOf("s.ref") + 1);
    // inside the bound :keys: the parameter's own place
    expect(positionIn(sent, query, sent.indexOf("VALUES") + 1)).toBe(query.indexOf(":keys") + 1);
    // in the wrapper: no position
    expect(positionIn(sent, query, 3)).toBeNull();
    expect(positionIn(sent, query, sent.length)).toBeNull();
    // a query not found in what was sent
    expect(positionIn("SELECT 1", query, 1)).toBeNull();
  });

  it("tells a line of the SQL sent against the person's query", () => {
    const q = "SELECT k._k,\n  s.tid\nFROM :keys k JOIN auth s ON s.ref = k.ref";
    const s2 = `SELECT * FROM (${q.replace(":keys", keys)}) q`;
    expect(lineIn(s2, q, 2)).toBe(2);
    expect(lineIn(s2, q, 4)).toBeNull();
  });
});

describe("serverTextOf: a column that doesn't exist, per engine", () => {
  const query = "SELECT k._k, s.tid FROM :keys k JOIN auth s ON s.ref = k.ref";
  const sent = `SELECT * FROM (${query.replace(":keys", "(VALUES (1, $1)) AS v(_k, ref)")}) q`;

  it("PostgreSQL: its message, the position in the person's query and the hint", () => {
    const e = noteSent(pg("column s.tid does not exist", { position: String(sent.indexOf("s.tid") + 1), hint: 'Perhaps you meant to reference the column "k.tid".', detail: "Key (ref)=(4111111111111111)" }), sent);
    const c = classify(e, t, query);
    expect([c.kind, c.code, c.message]).toEqual(["query", "42703", "The database refused the query (42703)."]);
    expect(c.serverText).toBe('column s.tid does not exist, at character 14. Hint: Perhaps you meant to reference the column "k.tid".');
    expect(withServerText(c)).toBe('The database refused the query (42703): column s.tid does not exist, at character 14. Hint: Perhaps you meant to reference the column "k.tid".');
    // without the statement sent or the query, no position; never the detail
    expect(classify(pg("column s.tid does not exist", { position: "131", detail: "x" }), t).serverText).toBe("column s.tid does not exist.");
  });

  it("SQL Server: its number, message and (for a query of several lines) line", () => {
    const multi = "SELECT k._k,\n  s.tid\nFROM :keys k JOIN auth s ON s.ref = k.ref";
    const e = noteSent(driverError("RequestError", "Invalid column name 'tid'.", { code: "EREQUEST", number: 207, lineNumber: 2, serverName: "core-db", originalError: { info: { number: 207, message: "Invalid column name 'tid'.", lineNumber: 2 } } }),
      `SELECT * FROM (${multi.replace(":keys", "(VALUES (1, @p0)) AS v(_k, ref)")}) q`);
    const c = classify(e, t, multi);
    expect([c.kind, c.code, c.serverText]).toEqual(["query", "207", "Invalid column name 'tid', at line 2."]);
    expect(withServerText(c)).not.toContain("core-db");
  });

  it("MySQL: the server's message, never the SQL mysql2 keeps beside it", () => {
    const c = classify(driverError("Error", "Unknown column 's.tid' in 'field list'", { code: "ER_BAD_FIELD_ERROR", errno: 1054, sqlState: "42S22", sqlMessage: "Unknown column 's.tid' in 'field list'", sql: "SELECT 'secret-value' …" }), t);
    expect([c.kind, c.code, c.serverText]).toEqual(["query", "1054", "Unknown column 's.tid' in 'field list'."]);
  });

  it("Oracle: the message without its code and help line", () => {
    const c = classify(driverError("Error", 'ORA-00904: "S"."TID": invalid identifier\nHelp: https://docs.oracle.com/error-help/db/ora-00904/', { code: "ORA-00904", errorNum: 904, offset: 13 }), t);
    expect([c.kind, c.code, c.serverText]).toEqual(["query", "ORA-00904", '"S"."TID": invalid identifier.']);
  });

  it("no server text for anything but a query's refusal: a login, a timeout, a driver's own failure, our own errors", () => {
    expect(classify(pg("password authentication failed for user recon_ro", { errno: "28P01" }), t)).toMatchObject({ kind: "login", serverText: null });
    expect(classify(pg("canceling statement due to statement timeout", { errno: "57014" }), t)).toMatchObject({ kind: "timeout", serverText: null });
    expect(classify(pg("terminating connection due to administrator command", { errno: "57P01" }), t)).toMatchObject({ serverText: null });
    expect(classify(Object.assign(new Error("Connection closed to core-db"), { code: "ERR_POSTGRES_CONNECTION_CLOSED" }), t).serverText).toBeNull();
    expect(classify(new Error("something in core-db"), t).serverText).toBeNull();
    const own = new ConnectorError("query", null, "Lookup x: the answer has no column _k.");
    expect(withServerText(own)).toBe("Lookup x: the answer has no column _k.");
  });

  it("is capped at SERVER_TEXT_MAX characters, hint included", () => {
    const long = classify(pg(`column ${"x".repeat(400)} does not exist`, { hint: "y ".repeat(200) }), t).serverText!;
    expect(long.length).toBeLessThanOrEqual(SERVER_TEXT_MAX);
    expect(long.endsWith("…")).toBe(true);
    expect(serverTextOf(pg("   "))).toBeNull();
  });
});
