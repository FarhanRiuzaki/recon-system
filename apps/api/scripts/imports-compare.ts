// Compares the new engine with what import-host loaded, date by date, without writing anything (plan Task 15):
//   bun scripts/imports-compare.ts <feed id or name> --from 2026-10-31 --to 2026-11-26
// Reads the DWH through the saved host connection (only checked SELECTs: the readiness query and every query card) and
// staging (STAGING_DATABASE_URL); prints one line per MIS date (with each card's rows when the feed has several) and the
// differences, and exits 1 when any date differs.
import { eq, sql } from "drizzle-orm";
import { db } from "../src/kernel/db";
import { closeStaging, compareDate, importFeeds } from "../src/modules/imports";

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const who = args[0]?.startsWith("--") ? undefined : args[0];
const from = opt("from"), to = opt("to");
if (!who || !from || !to) {
  console.error("usage: bun scripts/imports-compare.ts <feed id or name> --from YYYY-MM-DD --to YYYY-MM-DD");
  process.exit(2);
}
const isId = /^[0-9a-f-]{36}$/i.test(who);
const [feed] = await db.select().from(importFeeds).where(isId ? eq(importFeeds.id, who) : eq(sql`lower(${importFeeds.name})`, who.toLowerCase()));
if (!feed) { console.error(`no feed ${who}`); process.exit(2); }

let differs = 0;
for (let d = from; d <= to; d = new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) {
  const r = await compareDate(db, feed, d);
  if (r.result === "differs") differs++;
  // a feed of several query cards: the DWH rows of each card, then their sum
  const byCard = r.cards.length > 1 ? ` (${r.cards.map((c) => `${c.id}=${c.rows}`).join(" ")})` : "";
  console.log(`${d}  ${r.result.padEnd(9)} dwh=${r.dwhRows}${byCard} staging=${r.stagingRows} hash=${r.hashSame === null ? "-" : r.hashSame ? "same" : "DIFFERS"}`);
  for (const x of r.differences.slice(0, 20)) console.log(`    ${x}`);
  if (r.differences.length > 20) console.log(`    … ${r.differences.length - 20} more`);
}
console.log(differs ? `${differs} date(s) differ.` : "Every date compared is the same.");
await closeStaging();
process.exit(differs ? 1 : 0);
