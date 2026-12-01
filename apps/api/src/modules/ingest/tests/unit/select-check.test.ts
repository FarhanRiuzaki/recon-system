// SELECT only, enforced in code (select-check.ts; the owner's DWH rule): attacks that once passed a text check (a
// subquery broken out of with a parenthesis, statements SQL Server runs without ';', literals that fooled the quote
// matching, PostgreSQL's dollar quotes and E-strings, a writing CTE, functions that act on the server) refused on both
// paths that send a person's SELECT, a database source's own and a source lookup's; valid queries with text in quotes,
// bracketed names, arrays and parameters accepted.
import { describe, expect, it } from "bun:test";
import type { ConnectorError } from "../../connectors";
import { checkLookupSelect, checkSelect } from "../../connectors/dialect";
import { bindParams, tokenize } from "../../connectors/select-check";

type D = "postgres" | "mssql" | "mysql" | "oracle";
const why = (f: () => unknown) => { try { f(); return null; } catch (e) { return (e as ConnectorError).kind === "spec" ? (e as ConnectorError).message : `not a spec error: ${String(e)}`; } };
const LOOKUP = "SELECT k._k, t.v FROM :keys k JOIN dbo.t t ON t.a = k.a";

/** Each attack, the dialect it targets, and the start of the sentence that refuses it. */
const ATTACKS: [string, D, string, string][] = [
  ["a subquery broken out of", "mssql", `${LOOKUP}) q DISABLE TRIGGER ALL ON dbo.t SELECT * FROM (SELECT 1 AS id`, "The query"],
  ["a second statement without ;", "mssql", `${LOOKUP} SELECT 1 AS x`, "The query must be one SELECT: a second statement isn't allowed."],
  ["DISABLE", "mssql", `${LOOKUP} DISABLE TRIGGER ALL ON dbo.t`, "The query must be a plain SELECT: DISABLE isn't allowed."],
  ["ENABLE", "mssql", `${LOOKUP} ENABLE TRIGGER ALL ON dbo.t`, "The query must be a plain SELECT: ENABLE isn't allowed."],
  ["WRITETEXT", "mssql", `${LOOKUP} WRITETEXT dbo.t.c 0x00 'x'`, "The query must be a plain SELECT: WRITETEXT isn't allowed."],
  ["UPDATETEXT", "mssql", `${LOOKUP} UPDATETEXT dbo.t.c 0x00 0 NULL 'x'`, "The query must be a plain SELECT: UPDATETEXT isn't allowed."],
  ["RECEIVE", "mssql", `${LOOKUP} RECEIVE TOP (1) * FROM q`, "The query must be a plain SELECT: RECEIVE isn't allowed."],
  ["SEND", "mssql", `${LOOKUP} SEND ON CONVERSATION x`, "The query must be a plain SELECT: SEND isn't allowed."],
  ["COMMIT", "mssql", `${LOOKUP} COMMIT`, "The query must be a plain SELECT: COMMIT isn't allowed."],
  ["BEGIN", "mssql", `${LOOKUP} BEGIN TRAN`, "The query must be a plain SELECT: BEGIN isn't allowed."],
  ["SET", "mssql", `${LOOKUP} SET IMPLICIT_TRANSACTIONS OFF`, "The query must be a plain SELECT: SET isn't allowed."],
  ["DECLARE", "mssql", `${LOOKUP} DECLARE x int`, "The query must be a plain SELECT: DECLARE isn't allowed."],
  ["SAVE", "mssql", `${LOOKUP} SAVE TRANSACTION s`, "The query must be a plain SELECT: SAVE isn't allowed."],
  ["ROLLBACK", "mssql", `${LOOKUP} ROLLBACK`, "The query must be a plain SELECT: ROLLBACK isn't allowed."],
  ["GO", "mssql", `${LOOKUP} GO`, "The query must be a plain SELECT: GO isn't allowed."],
  ["WAITFOR", "mssql", `${LOOKUP} WAITFOR DELAY '00:10'`, "The query must be a plain SELECT: WAITFOR isn't allowed."],
  ["OPENROWSET", "mssql", `${LOOKUP} JOIN OPENROWSET('x', 'y', 'z') o ON 1 = 1`, "The query must be a plain SELECT: OPENROWSET isn't allowed."],
  ["OPENQUERY", "mssql", `${LOOKUP} JOIN OPENQUERY(srv, 'q') o ON 1 = 1`, "The query must be a plain SELECT: OPENQUERY isn't allowed."],
  ["OPENDATASOURCE", "mssql", `${LOOKUP} JOIN OPENDATASOURCE('x', 'y').db.dbo.t o ON 1 = 1`, "The query must be a plain SELECT: OPENDATASOURCE isn't allowed."],
  ["BULK", "mssql", `${LOOKUP} BULK INSERT t FROM 'f'`, "The query must be a plain SELECT"],
  ["SHUTDOWN", "mssql", `${LOOKUP} SHUTDOWN`, "The query must be a plain SELECT: SHUTDOWN isn't allowed."],
  ["KILL", "mssql", `${LOOKUP} KILL 55`, "The query must be a plain SELECT: KILL isn't allowed."],
  ["RECONFIGURE", "mssql", `${LOOKUP} RECONFIGURE`, "The query must be a plain SELECT: RECONFIGURE isn't allowed."],
  ["DBCC", "mssql", `${LOOKUP} DBCC FREEPROCCACHE`, "The query must be a plain SELECT: DBCC isn't allowed."],
  ["xp_ procedure", "mssql", `${LOOKUP} JOIN t2 ON xp_cmdshell = 1`, "The query must be a plain SELECT: XP_CMDSHELL isn't allowed."],
  ["sp_ procedure", "mssql", `${LOOKUP} JOIN t2 ON sp_executesql = 1`, "The query must be a plain SELECT: SP_EXECUTESQL isn't allowed."],
  ["a variable", "mssql", `${LOOKUP} WHERE @@TRANCOUNT = 1`, "The query has text it can't read safely: @."],
  ["SELECT INTO", "mssql", "SELECT k._k INTO #t FROM :keys k", "The query must be a plain SELECT: INTO isn't allowed."],
  ["an update lock", "mssql", `${LOOKUP} WITH (UPDLOCK)`, "The query must be a plain SELECT: UPDLOCK isn't allowed."],
  ["[a'] hiding a keyword in a 'string'", "mssql", `SELECT k._k, [a'] FROM :keys k DELETE FROM dbo.t WHERE 'x' = '`, "The query"],
  ["a quoted name holding a statement word", "mssql", `SELECT k._k FROM :keys k JOIN [CREATE] c ON 1 = 1`, "The query must be a plain SELECT: CREATE isn't allowed."],
  ['"a\'" hiding a keyword', "postgres", `SELECT k._k, "a'" FROM :keys k JOIN (DELETE FROM t RETURNING 1) d ON '' = ''`, "The query must be a plain SELECT: DELETE isn't allowed."],
  ["E'\\'' hiding a keyword", "postgres", "SELECT k._k, E'\\'' FROM :keys k WHERE 1 = 1 OR (DELETE FROM t) IS NULL OR '' = ''", "The query has text it can't read safely: E'…'."],
  ["$$'$$ hiding a keyword", "postgres", "SELECT k._k, $$'$$ FROM :keys k DELETE '", "The query has text it can't read safely: $."],
  ["a $tag$ quote", "postgres", "SELECT k._k, $q$ x $q$ FROM :keys k", "The query has text it can't read safely: $."],
  ["U&'…'", "postgres", "SELECT k._k, U&'d\\0061t' FROM :keys k", "The query has text it can't read safely: U&."],
  ["a backslash in a literal", "postgres", "SELECT k._k, 'a\\' FROM :keys k", "The query has text it can't read safely: a backslash inside a text in quotes."],
  ["a writing CTE", "postgres", "WITH d AS (DELETE FROM t RETURNING *) SELECT k._k FROM :keys k, d", "The query must be a plain SELECT: DELETE isn't allowed."],
  ["a CTE that isn't a SELECT", "postgres", "WITH d AS (TABLE t) SELECT k._k FROM :keys k, d", "Each part of the query's WITH must be a SELECT."],
  ["dblink_exec", "postgres", "SELECT k._k, dblink_exec('host=x', 'drop table t') FROM :keys k", "The query must be a plain SELECT: DBLINK_EXEC isn't allowed."],
  ["pg_terminate_backend", "postgres", "SELECT k._k, pg_terminate_backend(1) FROM :keys k", "The query must be a plain SELECT: PG_TERMINATE_BACKEND isn't allowed."],
  ["pg_cancel_backend", "postgres", "SELECT k._k, pg_cancel_backend(1) FROM :keys k", "The query must be a plain SELECT: PG_CANCEL_BACKEND isn't allowed."],
  ["pg_advisory_lock", "postgres", "SELECT k._k, pg_advisory_lock(1) FROM :keys k", "The query must be a plain SELECT: PG_ADVISORY_LOCK isn't allowed."],
  ["lo_import", "postgres", "SELECT k._k, lo_import('/etc/passwd') FROM :keys k", "The query must be a plain SELECT: LO_IMPORT isn't allowed."],
  ["nextval", "postgres", "SELECT k._k, nextval('s') FROM :keys k", "The query must be a plain SELECT: NEXTVAL isn't allowed."],
  ["setval", "postgres", "SELECT k._k, setval('s', 1) FROM :keys k", "The query must be a plain SELECT: SETVAL isn't allowed."],
  ["set_config", "postgres", "SELECT k._k, set_config('x', 'y', false) FROM :keys k", "The query must be a plain SELECT: SET_CONFIG isn't allowed."],
  ["pg_sleep", "postgres", "SELECT k._k, pg_sleep(60) FROM :keys k", "The query must be a plain SELECT: PG_SLEEP isn't allowed."],
  ["COPY", "postgres", "SELECT k._k FROM :keys k COPY t TO PROGRAM 'x'", "The query must be a plain SELECT: COPY isn't allowed."],
  ["SQL run as text", "postgres", "SELECT k._k, query_to_xml('delete from t', true, true, '') FROM :keys k", "The query must be a plain SELECT: QUERY_TO_XML isn't allowed."],
  ["; between statements", "postgres", `${LOOKUP}; DROP TABLE t`, "The query must be one SELECT, without ';'."],
  ["a line comment", "postgres", `${LOOKUP} -- hidden`, "The query must have no comments (-- or /* */ or #)."],
  ["a block comment", "postgres", "SELECT /* x */ k._k FROM :keys k", "The query must have no comments (-- or /* */ or #)."],
  ["a MySQL # comment", "mysql", "SELECT k._k FROM :keys k # x", "The query must have no comments (-- or /* */ or #)."],
  ["Oracle's q'…'", "oracle", "SELECT k._k, q'[x']' FROM :keys k", "The query has text it can't read safely: q'…'."],
  ["a parenthesis never closed", "postgres", "SELECT k._k FROM (:keys k", "The query opens a parenthesis it never closes."],
  ["a parenthesis never opened", "postgres", "SELECT k._k FROM :keys k)", "The query closes a parenthesis it never opened."],
  ["a text never closed", "postgres", "SELECT k._k, 'abc FROM :keys k", "The query has a text in quotes that never ends."],
  ["a bracketed name never closed", "mssql", "SELECT k._k, [abc FROM :keys k", "The query has a name in brackets that never ends."],
  ["a quoted name never closed", "postgres", 'SELECT k._k, "abc FROM :keys k', "The query has a name in quotes that never ends."],
  ["not a SELECT", "postgres", "DELETE FROM t", "The query must start with SELECT or WITH."],
];

describe("SELECT only: every attack refused, on a source's own SELECT and on a lookup's", () => {
  for (const [name, d, q, start] of ATTACKS) {
    it(`${name} (${d})`, () => {
      const own = why(() => checkSelect(d, q));
      expect(own).not.toBeNull();
      expect(own!.startsWith(start)).toBe(true);
      if (d === "postgres" || d === "mssql") {
        const lookup = why(() => checkLookupSelect(d, q));
        expect(lookup).not.toBeNull();
        expect(lookup!.startsWith(start)).toBe(true);
      }
    });
  }
});

describe("valid queries pass", () => {
  it.each([
    ["mssql", "SELECT k._k, t.[order], [select] AS s, N'Café' AS n FROM :keys k JOIN [dbo].[t] t WITH (NOLOCK) ON t.a = k.a"],
    ["mssql", "SELECT k._k, MAX(t.auth_by) AS auth_by FROM :keys k JOIN dbo.auth_log t ON t.code = k.code AND t.note <> 'DELETE; -- /* x */' GROUP BY k._k"],
    ["postgres", "SELECT k._k, t.tags[1] AS tag, t.at::date AS d, 'it''s ''quoted''' AS q FROM :keys k JOIN t ON t.a = k.a WHERE t.d = CAST(k.d AS date)"],
    ["postgres", "WITH last AS (SELECT a, MAX(b) AS b FROM t GROUP BY a) SELECT k._k, l.b FROM :keys k JOIN last l ON l.a = k.a"],
    ["postgres", "SELECT k._k FROM :keys k WHERE EXISTS (SELECT 1 FROM t WHERE t.a = k.a UNION ALL SELECT 1 FROM u WHERE u.a = k.a)"],
    ["postgres", "SELECT k._k, x.n FROM :keys k, unnest(ARRAY[1, 2]) WITH ORDINALITY AS x(v, n)"],
  ] as const)("%s: %s", (d, q) => {
    expect(why(() => checkLookupSelect(d, q))).toBeNull();
    expect(checkSelect(d, `  ${q}\n`)).toBe(q);
  });
  it("a source's SELECT with its date parameters, a union, a quoted DWH name", () => {
    for (const q of [
      `SELECT "TLBTCD" FROM "HISTORY_TLHIST" WHERE "JULIAN_MIS_DATE" = :julian_mis_date AND "RMAPID" = 'PAY TICKET KAI'`,
      "select a from t where d = :business_date union select a from u where d = :business_date",
    ]) expect(checkSelect("postgres", q)).toBe(q);
  });
});

describe("parameters are bound on tokens, never inside text or a quoted name", () => {
  it("binds :business_date in the code only", () => {
    const q = "SELECT ':business_date' AS t, [x:business_date] FROM t WHERE d = :business_date";
    expect(bindParams("mssql", q, { business_date: () => "@p0" })).toBe("SELECT ':business_date' AS t, [x:business_date] FROM t WHERE d = @p0");
    expect(tokenize("postgres", "SELECT a::date").map((t) => t.kind)).toEqual(["word", "word", "op", "word"]);
  });
});
