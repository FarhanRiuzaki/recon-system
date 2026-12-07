// Synthetic print reports for the Report format's tests (spec 2026-12-01 §7, §8): each mimics one layout family of the
// owner's samples (page headers, column titles, two-line records, label : value blocks cut by a page break, context
// lines, a column printed once per group, total lines per section or per file, several tables in one report). Every
// number is made up: card numbers are Luhn-valid on the 999999 test prefix, nothing comes from a real file.

/** A small deterministic generator, so a fixture is the same on every run. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const pad = (v: string | number, w: number, right = false) => (right ? String(v).padStart(w) : String(v).padEnd(w));
/** A line with each text at its position (0-based); `[pos, text, w]` right-aligns the text in `w` characters ending at pos + w. */
function at(parts: ([number, string] | [number, string, number])[]): string {
  let l = "";
  for (const [pos, text, w] of parts) {
    const t = w === undefined ? text : text.padStart(w);
    if (l.length < pos) l = l.padEnd(pos);
    l = l.slice(0, pos) + t + l.slice(pos + t.length);
  }
  return l.replace(/\s+$/, "");
}
const money = (cents: number) => `${Math.floor(cents / 100).toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`;
const moneyInt = (n: number) => n.toLocaleString("en-US");

/** A fake 16-digit card number on the 999999 prefix with a valid Luhn digit. */
export function fakeCard(n: number): string {
  const body = `999999${String(n).padStart(9, "0")}`;
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    let d = Number(body[body.length - 1 - i]);
    if (i % 2 === 0) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return `${body}${(10 - (sum % 10)) % 10}`;
}

export type Fixture = { text: string; lines: string[]; rows: number; amount: number };
const done = (lines: string[], rows: number, amount: number): Fixture => ({ text: `${lines.join("\n")}\n`, lines, rows, amount });

/**
 * Two lines per record (a debit EFT report): ASA carriage control, a page header with label : value pairs and the page
 * number, the issuer printed once per section (a context line), two column-title lines between rulers, a section's
 * TOTAL / FREK. / JUMLAH block; a section runs over several pages. `sections` × `perSection` records, `perPage` a page.
 */
export function twoLineReport(o: { sections?: number; perSection?: number; perPage?: number; seed?: number; badTotal?: boolean } = {}): Fixture {
  const sections = o.sections ?? 4, per = o.perSection ?? 9, perPage = o.perPage ?? 5;
  const rnd = seeded(o.seed ?? 7);
  const out: string[] = [];
  let page = 0, no = 0, rows = 0, total = 0;
  const rule = ` +${"-".repeat(110)}+`;
  const header = (issuer: string) => {
    page++;
    out.push(`1 RETENSI   : RA.1B/6B/2T              LAPORAN TRANSAKSI EFT DEBIT                         FREKWENSI :   HARIAN`);
    out.push(`  LAPORAN   : B24-DNA01                ACQUIRER: XX-BANK SAMPLE                            TANGGAL   : 04-10-26`);
    out.push(`                                                                                           HALAMAN   : ${pad(page, 8, true)}`);
    out.push(`  ISSUER    : ${issuer}`);
    out.push(`0${rule.slice(1)}`);
    out.push(`   NO.    TANGGAL   JAM      TX-CD  NO-KARTU                    AMOUNT        FEE   TRACE-NO`);
    out.push(`          REF-NO                     TERM-ID     MERCHANT`);
    out.push(rule);
  };
  for (let s = 0; s < sections; s++) {
    const issuer = `A${String.fromCharCode(65 + s)}-BANK ${["ALPHA", "BRAVO", "CHARLIE", "DELTA", "ECHO", "FOXTROT"][s % 6]}`;
    let count = 0, sum = 0;
    for (let r = 0; r < per; r++) {
      if (r % perPage === 0) header(issuer);
      no++; count++; rows++;
      const cents = Math.round(rnd() * 90_000_00) + 1_000_00;
      sum += cents; total += cents;
      const fee = Math.round(cents * 0.006);
      const time = `${pad(10 + (r % 10), 2)}:${String(10 + r).padStart(2, "0")}:${String((r * 7) % 60).padStart(2, "0")}`;
      out.push(` ${pad(no, 7, true)}  03/10/26  ${time} 10     ${fakeCard(no)}  ${pad(money(cents), 13, true)} ${pad(money(fee), 10, true)}   ${String(no * 13).padStart(6, "0")}`);
      out.push(`          ${String(100300000000 + no)}               ${String(50028000 + no)}    SHOP-${no} ${["JAKARTA", "BANDUNG", "DEPOK"][no % 3]}`);
    }
    out.push(`0 TOTAL                    FREK.          JUMLAH IDR`);
    out.push(`0 SALES                ${pad(count, 7, true)}  ${pad(money(o.badTotal && s === sections - 1 ? sum + 100 : sum), 18, true)}`);
    out.push(rule);
  }
  return done(out, rows, total);
}

/**
 * Label : value blocks (a card scheme's outgoing report): a centred page title, a REPORT ID line with dates and the
 * page, the record type, a ruler; a record is a block of LABEL:value lines from PAN: to the next ruler, one of them a
 * composite amount ("1,185,000.00-360 (2)"); `cutAt` blocks are cut by a page break; a HASH TOTALS line at the end gives
 * the count and the amount in minor units (×100).
 */
export function labelReport(o: { records?: number; perPage?: number; seed?: number } = {}): Fixture {
  const records = o.records ?? 12, perPage = o.perPage ?? 4;
  const rnd = seeded(o.seed ?? 11);
  const out: string[] = [];
  let page = 0, total = 0;
  const rule = "-".repeat(100);
  const header = () => {
    page++;
    out.push(`                                   SAMPLE BANK CARD SYSTEM`);
    out.push(`                           * SCHEME OUTGOING TRANSACTION REPORT *`);
    out.push(`REPORT ID  CXRM010-2           SYS DATE  2026/10/04          REP DATE  2026/10/03          PAGE ${pad(page, 8, true)}`);
    out.push(`1240 -200 PRESENTMENT`);
    out.push(rule);
  };
  header();
  for (let r = 0; r < records; r++) {
    const cents = Math.round(rnd() * 5_000_000_00) + 10_000_00;
    total += cents;
    const block = [
      `  PAN:${fakeCard(r + 1)}    RSN :1401  TRAN DTE:261003  PROC CDE:000000`,
      `  ARN:${String(74000000000000000 + r)}   IRD :61    MCC :7298        TRAN TME:${String(10 + (r % 12)).padStart(2, "0")}${String((r * 7) % 60).padStart(2, "0")}${String((r * 13) % 60).padStart(2, "0")}`,
      `  AMOUNTS: TRAN:      ${pad(money(cents), 16, true)}-360 (2)`,
      `  MERCHNT:SHOP ${pad(r + 1, 22)} CITY:JAKARTA`,
    ];
    // the third record of each page runs over the page break after its second line
    const cut = r % perPage === perPage - 1 && r < records - 1;
    if (cut) { out.push(...block.slice(0, 2)); header(); out.push(...block.slice(2)); } else out.push(...block);
    out.push(rule);
    if (!cut && r % perPage === perPage - 2 && r < records - 1) header();
  }
  out.push(`  *** HASH TOTALS ***  COUNT= ${pad(records, 8, true)}   TRAN AMT= ${pad(moneyInt(total), 20, true)}   SETL AMT= 0`);
  return done(out, records, total);
}

/**
 * Two tables in one report (an ATM switch's host-to-host report): terminal activity and cardholder activity, each over
 * its pages (the title on the page header tells them apart) and each closed by its APPLICATION ACTIVITY TOTALS block,
 * whose count is approved + declined.
 */
export function multiKindReport(o: { terminal?: number; cardholder?: number; perPage?: number; seed?: number } = {}): Fixture & { terminal: { rows: number; amount: number }; cardholder: { rows: number; amount: number } } {
  const per = o.perPage ?? 6;
  const rnd = seeded(o.seed ?? 3);
  const out: string[] = [];
  let page = 0;
  const kinds = { terminal: { rows: 0, amount: 0 }, cardholder: { rows: 0, amount: 0 } };
  const table = (kind: "terminal" | "cardholder", n: number, rpt: string) => {
    let approved = 0, declined = 0, sumOk = 0, sumNo = 0;
    for (let r = 0; r < n; r++) {
      if (r % per === 0) {
        page++;
        out.push(`# ATM SAMPLE Bank                ${kind === "terminal" ? "TERMINAL ACTIVITY REPORT  " : "CARDHOLDER ACTIVITY REPORT"}                RPT NO : ${rpt}`);
        out.push(`                                 BALANCE INQUIRY AND CASH WITHDRAWAL       DATE   : 01/12/2026     PAGE : ${page}`);
        out.push("=".repeat(96));
        out.push(at([[0, "TRAN"], [10, "TRAN"], [18, "CARD ACCT"], [39, "TRAN TYPE"], [50, "TERMINAL"], [63, "TRANSACTION"], [77, "RES"]]));
        out.push(at([[0, "DATE"], [10, "TIME"], [18, "NUMBER"], [50, "NBR"], [66, "AMOUNT"], [77, "COD"]]));
        out.push("-".repeat(96));
      }
      const amount = (Math.floor(rnd() * 20) + 1) * 50_000;
      const ok = r % 7 !== 6;
      if (ok) { approved++; sumOk += amount; } else { declined++; sumNo += amount; }
      kinds[kind].rows++;
      kinds[kind].amount += amount;
      const time = `${String(r % 24).padStart(2, "0")}${String((r * 7) % 60).padStart(2, "0")}${String((r * 11) % 60).padStart(2, "0")}`;
      out.push(at([[0, "30112026"], [10, time], [18, fakeCard(kind === "terminal" ? 500 + r : 900 + r)], [39, kind === "terminal" ? "ACQ WTH" : "ISS INQ"], [50, String(8000 + r * 3)], [60, moneyInt(amount), 12], [77, ok ? "00" : "51"]]));
    }
    out.push("");
    out.push(`** APPLICATION ACTIVITY TOTALS **`);
    out.push(`TOTAL TRX APPROVED: ${approved}   TOTAL NOMINAL APPROVED: ${moneyInt(sumOk + sumNo)}`);
    out.push(`TOTAL TRX DECLINED: ${declined}   TOTAL NOMINAL DECLINED: ${moneyInt(sumNo)}`);
    out.push("");
  };
  table("terminal", o.terminal ?? 20, "BMS1012");
  table("cardholder", o.cardholder ?? 14, "BMS1010");
  return { ...done(out, kinds.terminal.rows + kinds.cardholder.rows, kinds.terminal.amount + kinds.cardholder.amount), ...kinds };
}

/**
 * A column printed once per group (a merchant payment list): the merchant id on its first row only, a page per
 * merchant, dates printed YY/MM/DD (26/10/03: either way round without a report date), a TOTAL line under each merchant.
 */
export function fillDownReport(o: { merchants?: number; seed?: number } = {}): Fixture & { mids: string[] } {
  const merchants = o.merchants ?? 6;
  const rnd = seeded(o.seed ?? 5);
  const out: string[] = [];
  let page = 0, rows = 0, total = 0;
  const mids: string[] = [];
  for (let m = 0; m < merchants; m++) {
    page++;
    out.push(`04/10/26  00:44:17                                   Merchant Payment List Detail          PAGE ${pad(page, 4, true)}`);
    out.push(at([[8, "MID"], [17, "TID"], [28, "SETTLE"], [39, "TRAN"], [50, "CARD"], [70, "CARD"], [87, "TRAN"]]));
    out.push(at([[28, "DATE"], [39, "DATE"], [50, "NUMBER"], [70, "TYPE"], [85, "AMOUNT"]]));
    const mid = String(5063 + m * 117);
    let sum = 0;
    const n = 2 + (m % 4);
    for (let r = 0; r < n; r++) {
      const cents = Math.round(rnd() * 900_000_00) + 5_000_00;
      sum += cents; total += cents; rows++;
      mids.push(mid);
      const type = ["VS01", "MC03", "BMSY", "CF01", "VS04"][(m + r * 2) % 5]!;
      out.push(at([[0, r === 0 ? mid : "", 11], [14, String(50025000 + m)], [28, "26/10/03"], [39, "26/10/03"], [50, `43${(m * 7 + r) % 10}306${r}XXXXX${String(5850 + r * 31).slice(-4)}`], [70, type], [75, money(cents), 16]]));
    }
    out.push(`${" ".repeat(60)}${"-".repeat(31)}`);
    out.push(at([[60, "TOTAL"], [75, money(sum), 16]]));
  }
  return { ...done(out, rows, total), mids };
}

/**
 * Refunds printed with a trailing minus (a merchant payment list's MDR detail): three amounts per row, each right-aligned
 * with one character after it for its sign, so a refund prints "241,998.00-" and the description one space on; dates
 * printed YY-MM-DD; a TOTAL under each merchant, FINAL TOTALS at the end. The rows `refunds` names are refunds, too few
 * for their "-" to count as an occupied character. Sums in cents (tran, nett) and millionths (disc).
 */
export function refundReport(o: { merchants?: number; perMerchant?: number; refunds?: number[]; seed?: number } = {}): Fixture & { tran: number; disc: number; nett: number; refunds: number } {
  const merchants = o.merchants ?? 40, per = o.perMerchant ?? 10, refunds = new Set(o.refunds ?? [37, 213]);
  const rnd = seeded(o.seed ?? 11);
  const micro = (m: number) => `${Math.floor(m / 1e6).toLocaleString("en-US")}.${String(m % 1e6).padStart(6, "0")}`.replace(/^0\./, ".");
  const signed = (pos: number, v: number, text: (x: number) => string): [number, string, number][] => [[pos, text(Math.abs(v)), 16], ...(v < 0 ? [[pos + 16, "-", 1] as [number, string, number]] : [])];
  const out: string[] = [];
  let rows = 0, tran = 0, disc = 0, nett = 0;
  for (let m = 0; m < merchants; m++) {
    out.push(`04/10/26  00:44:17                                   Merchant Payment List Detail          PAGE ${pad(m + 1, 4, true)}`);
    out.push(at([[8, "MID"], [17, "TID"], [28, "TRAN"], [39, "CARD"], [56, "CARD"], [72, "TRAN"], [89, "DISC"], [106, "NETT"], [112, "TRAN"]]));
    out.push(at([[28, "DATE"], [39, "NUMBER"], [56, "TYPE"], [70, "AMOUNT"], [87, "AMOUNT"], [104, "AMOUNT"], [112, "DESCRIPTION"]]));
    const mid = String(5063 + m * 117);
    let st = 0, sd = 0, sn = 0;
    for (let r = 0; r < per; r++, rows++) {
      const refund = refunds.has(rows);
      const cents = Math.round(rnd() * 900_000_00) + 5_000_00;
      const t = refund ? -cents : cents, d = refund ? 0 : cents * 180, n = refund ? -cents : cents - Math.round(cents * 0.018);
      st += t; sd += d; sn += n;
      out.push(at([[0, mid, 11], [14, String(50025000 + m)], [28, "26-10-03"], [39, `43${(m * 7 + r) % 10}306${r % 10}XXXXX${String(5850 + r * 31).slice(-4)}`],
        [56, ["VS01", "MC03", "BMSY", "CF01", "VS04"][(m + r * 2) % 5]!], ...signed(60, t, money), ...signed(77, d, micro), ...signed(94, n, money), [112, refund ? "QR PAY REFUND" : "COFFEE BEAN"]]));
    }
    tran += st; disc += sd; nett += sn;
    out.push(`${" ".repeat(44)}${"-".repeat(67)}`);
    out.push(at([[44, "TOTAL"], ...signed(60, st, money), ...signed(77, sd, micro), ...signed(94, sn, money)]));
  }
  out.push("", at([[44, "FINAL TOTALS"]]), at([[44, "TOTAL"], ...signed(60, tran, money), ...signed(77, disc, micro), ...signed(94, nett, money)]));
  return { ...done(out, rows, tran), tran, disc, nett, refunds: refunds.size };
}

/** Codes a journal's DB and CR totals count (the rest, an inter-transfer 3900, is in neither). */
export const JOURNAL_DB = ["3102", "3300"];
export const JOURNAL_CR = ["8871"];
/**
 * Values printed above their rows (a card journal): BANK CODE and PRODT CODE in the page header, the product changing
 * between sections; two lines per record; each product's TOT DB / TOT CR block counts only the DB and CR codes.
 */
export function journalReport(o: { products?: number; perProduct?: number; perPage?: number; seed?: number; bare?: number[] } = {}): Fixture & { products: string[] } {
  const products = o.products ?? 3, per = o.perProduct ?? 10, perPage = o.perPage ?? 6;
  const rnd = seeded(o.seed ?? 9);
  const codes = ["3900", "3102", "3300", "8871", "3900"];
  const out: string[] = [];
  let page = 0, rows = 0, total = 0;
  const names: string[] = [];
  for (let p = 0; p < products; p++) {
    const prodt = String(100 + p * 10);
    names.push(prodt);
    const t = { dbn: 0, dba: 0, crn: 0, cra: 0 };
    for (let r = 0; r < per; r++) {
      if (r % perPage === 0) {
        page++;
        out.push(`                                 SAMPLE - CARD PRODUCTION`);
        out.push(`                                    TRANSACTION JOURNAL`);
        out.push(`REPORT ID     SCM5420B-02        SYS DATE      03/10/2026        REP DATE    04/10/2026     PAGE ${pad(page, 3, true)}`);
        out.push(`BANK CODE          0426             PT SAMPLE BANK TBK`);
        // `bare`: products printed without their description (SCM5420H_01, owner 7 Dec: another page header key, one table)
        out.push(o.bare?.includes(p) ? `PRODT CODE         ${prodt}` : `PRODT CODE         ${prodt}       KARTU KREDIT ${["SILVER", "GOLD", "PLATINUM", "TITANIUM"][p % 4]}`);
        out.push(at([[8, "CARD"], [26, "TRAN CDE"], [40, "TRAN AMT"], [50, "TRAN DATE"], [62, "SOURCE"], [70, "DESC"]]));
        out.push(at([[1, "XP CDE"], [10, "STATUS"], [26, "ACCT"]]));
      }
      const code = codes[(r + p) % codes.length]!;
      const cents = Math.round(rnd() * 5_000_000_00) + 1_000;
      rows++; total += cents;
      if (JOURNAL_DB.includes(code)) { t.dbn++; t.dba += cents; }
      if (JOURNAL_CR.includes(code)) { t.crn++; t.cra += cents; }
      out.push(at([[1, fakeCard(2000 + rows)], [28, code], [33, money(cents), 15], [50, "03/10/2026"], [62, "0003"], [70, code === "3900" ? "RETAIL INTER TRANSFER DB" : code === "8871" ? "PAYMENT RECEIVED" : "LATE CHARGE ADJUSTMENT"]]));
      out.push(at([[4, ["R1", "RC", "OL"][r % 3]!], [14, String((r % 3) + 1)], [26, String(1234567890100 + rows)]]));
    }
    out.push(`   TOT DB NBR     TOT DB AMT        TOT CR NBR     TOT CR AMT`);
    out.push(` TOTAL  ${String(t.dbn).padStart(6, "0")}  ${pad(money(t.dba), 16, true)}   ${String(t.crn).padStart(6, "0")}  ${pad(money(t.cra), 16, true)}`);
    out.push("");
  }
  return { ...done(out, rows, total), products: names };
}

/** A report's text as a byte stream of `chunk`-sized pieces, made on demand (a big file without holding it). */
export async function* streamOf(lines: () => Generator<string>, chunk = 64 * 1024): AsyncGenerator<Uint8Array> {
  const enc = new TextEncoder();
  let buf = "";
  for (const l of lines()) {
    buf += `${l}\n`;
    if (buf.length >= chunk) { yield enc.encode(buf); buf = ""; }
  }
  if (buf) yield enc.encode(buf);
}

/** `records` two-line records in the twoLineReport layout, one section of `perPage`-record pages, made line by line. */
export function* bigTwoLine(records: number, perPage = 40): Generator<string> {
  const small = twoLineReport({ sections: 1, perSection: perPage, perPage });
  const head = small.lines.slice(0, 8);
  const body = small.lines.slice(8, 8 + perPage * 2);
  for (let i = 0; i < records; i += perPage) {
    yield* head;
    yield* body;
  }
}
