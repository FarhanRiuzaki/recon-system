import { describe, expect, it } from "vitest";
import { lookupSqlOutline } from "./lookup-sql";
import { lookupFormSql } from "./lookups";

describe("lookupSqlOutline: the keys and columns a lookup's SQL names (a suggestion, never a check)", () => {
  it("the owner's lookup: k.<name> in ON and WHERE are the keys, MAX(...) AS x a column, _k left out", () => {
    const q = `SELECT k._k, MAX(t.auth_system) AS auth_system
FROM :keys k
JOIN dbo.auth_log t ON t.auth_code = k.auth_code AND t.card_no = k.card_number
WHERE t.tran_date = k.tran_date
GROUP BY k._k`;
    expect(lookupSqlOutline(q)).toEqual({ keys: ["auth_code", "card_number", "tran_date"], columns: ["auth_system"], unnamed: 0 });
  });

  it("aliases with and without AS, plain columns, SQL Server's name = expr, all in lower case", () => {
    const q = "SELECT k._k, t.Auth_By, t.branch AS Branch, MAX(t.x) mx, name2 = t.y, COUNT(*) AS n FROM :keys k JOIN t ON t.a = k.a";
    expect(lookupSqlOutline(q).columns).toEqual(["auth_by", "branch", "mx", "name2", "n"]);
  });

  it("quoted identifiers, both engines' quotes: k.\"Name\" and [Name] read in lower case", () => {
    const q = 'SELECT k."_k", t."Auth By" AS "AuthBy", [Status] FROM :keys AS keyrow JOIN t ON t.a = keyrow."Code" AND t.b = [keyrow].[card]';
    expect(lookupSqlOutline(q)).toEqual({ keys: ["code", "card"], columns: ["authby", "status"], unnamed: 0 });
  });

  it("counts an item without a name of its own (* or an expression without AS) and keeps it out", () => {
    expect(lookupSqlOutline("SELECT k._k, t.*, t.a + 1, CASE WHEN t.x = 1 THEN 'Y' ELSE 'N' END FROM :keys k JOIN t ON t.a = k.a")).toEqual({ keys: ["a"], columns: [], unnamed: 3 });
  });

  it("a key only in a subquery or EXISTS is still a key; text in quotes and comments are not read", () => {
    const q = "SELECT k._k FROM :keys k WHERE EXISTS (SELECT 1 FROM t WHERE t.a = k.auth_code AND t.s = 'k.not_a_key') -- k.nor_this";
    expect(lookupSqlOutline(q)).toEqual({ keys: ["auth_code"], columns: [], unnamed: 0 });
  });

  it("DISTINCT and SQL Server's TOP are not columns; nothing read yet answers no columns", () => {
    expect(lookupSqlOutline("SELECT DISTINCT TOP (1) k._k, t.v FROM :keys k JOIN t ON t.a = k.a").columns).toEqual(["v"]);
    expect(lookupSqlOutline("")).toEqual({ keys: [], columns: null, unnamed: 0 });
  });

  it("reads what the form writes the same way the form names it", () => {
    const q = lookupFormSql({ table: "dbo.auth_log", match: ["AUTH_CODE", "CARD"], columns: ["AUTH_BY"], pick: "max" }, ["auth_code", "card_number"]);
    expect(lookupSqlOutline(q)).toEqual({ keys: ["auth_code", "card_number"], columns: ["auth_by"], unnamed: 0 });
  });
});
