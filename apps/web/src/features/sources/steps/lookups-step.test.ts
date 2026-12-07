import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { SourceLookup, SourcePreviewDto, SourceSpec } from "@starterkit/shared/contracts/sources";
import { TooltipProvider } from "@starterkit/ui/ui/tooltip";
import { LookupsStep, type LookupsStepProps } from "./lookups";
import { ctl } from "./model";

const lookup = (o: Partial<SourceLookup> = {}): SourceLookup => ({
  name: "otorisasi", connection: "c1", keys: [{ as: "auth_code", from: "row.auth_code" }], query: "SELECT k._k, t.auth_by FROM :keys k JOIN dbo.auth_log t ON t.auth_code = k.auth_code",
  columns: ["auth_by"], required: true, ...o,
});
const spec = (l: SourceLookup): SourceSpec => ({
  fields: [{ name: "auth_code", type: "string", nullable: true, trim: true }, { name: "event_time", type: "datetime", nullable: false, trim: true }],
  mapping: { business_date: { field: "event_time" }, attrs: {} }, derive: {}, key_fields: [], mutable: false, calendar: "id-default", lookups: [l],
  input: { kind: "db_watermark", table: "t", watermark: { column: "event_time", id_columns: ["auth_code"] }, chunk: 100 },
});
const render = (l: SourceLookup, o: Partial<LookupsStepProps> = {}) => renderToStaticMarkup(h(TooltipProvider, null, h(LookupsStep, {
  spec: spec(l), setSpec: () => {}, err: () => undefined, errors: {}, onOpen: () => {}, typedNames: {}, onTypedName: () => {}, canChange: true, spaceId: "s", sourceId: "x",
  connections: [], onConnection: () => {}, preview: { result: null, error: null, pending: false }, onTest: () => {}, count: null, ...o,
})));
const ID = ctl("lookups.0.timeoutSeconds");
const input = (html: string) => new RegExp(`<input[^>]*id="${ID}"[^>]*>`).exec(html)?.[0] ?? "";

describe("the Lookups step's query timeout (owner, 3 Dec)", () => {
  it("each lookup has a Query timeout in seconds beside its query, 60 when the spec leaves it out, with its note", () => {
    const html = render(lookup());
    expect(html).toContain(`<label for="${ID}" class="text-label text-fg">Query timeout</label>`);
    expect(input(html)).toContain('value="60"');
    expect(input(html)).toContain('inputMode="numeric"');
    expect(html).toContain("How long one batch of up to 500 rows may take; the test on the sample waits at most 60 s.");
    expect(html).toContain("seconds");
    // after the query: the field sits under the Query textarea
    expect(html.indexOf(`id="${ID}"`)).toBeGreaterThan(html.indexOf(`id="${ctl("lookups.0.query")}"`));
    expect(input(render(lookup({ timeoutSeconds: 240 })))).toContain('value="240"');
  });
  it("in the form mode too, under the SQL the form writes", () => {
    const html = render(lookup({ form: { table: "dbo.auth_log", match: ["auth_code"], columns: ["auth_by"], pick: "one" }, query: "SELECT k._k, t.auth_by AS auth_by\nFROM :keys k\nJOIN dbo.auth_log t ON t.auth_code = k.auth_code" }));
    expect(input(html)).toContain('value="60"');
  });
  it("an error stands at the field: marked invalid and said under it", () => {
    const html = render(lookup({ timeoutSeconds: 3 }), { err: (id) => (id === ID ? "Enter 5 to 300 seconds." : undefined) });
    expect(input(html)).toContain('aria-invalid="true"');
    expect(input(html)).toContain(`${ID}-error`);
    expect(html).toContain("Enter 5 to 300 seconds.");
  });
});

describe("Test on the sample's result (owner, 3 Dec)", () => {
  const result: SourcePreviewDto = {
    lines: 200, ok: 66, skipped: 0, quarantined: 33, deleted: 0, columns: [], records: [],
    quarantine: Array.from({ length: 33 }, (_, i) => ({ line: i + 1, cells: [], reasons: { disc_amount: "more than 2 decimal places" } })),
    lookups: { skipped: 101, each: [{ name: "otorisasi", sent: 180, matched: 79 }], rows: [{ line: 4, outcome: "kept", by: null, values: { otorisasi: { auth_by: "S" } } }, { line: 5, outcome: "skipped", by: "otorisasi", values: { otorisasi: null } }] },
  };
  it("says at the top how many rows passed, a tile per outcome, keys per lookup, the reasons with counts, then the rows with a filter", () => {
    const html = render(lookup(), { preview: { result, error: null, pending: false } });
    expect(html).toContain("200 sample rows: 66 kept, 101 skipped by otorisasi (no match), 33 quarantined.");
    // labelled numbers: total, kept, skipped by each lookup (no match), quarantined; no "left out" tile when none was
    const tile = (label: string) => new RegExp(`title="${label}">${label}</span>(?:(?!data-slot="stat-tile").)*?text-stat[^>]*>([^<]*)<`).exec(html)?.[1];
    expect([tile("Sample rows"), tile("Kept"), tile("Skipped by otorisasi"), tile("Quarantined")]).toEqual(["200", "66", "101", "33"]);
    expect(html).not.toContain('title="Left out by the conditions"');
    expect(html).toContain("180 sent · 79 found · 44%");
    expect(html).toContain("disc_amount: more than 2 decimal places");
    expect(html).toContain("× 33");
    expect(html).toContain('aria-label="Sample rows through the lookups"');
    expect(html).toContain("Show rows");
  });
  it("before the test, says what it shows; a failed test keeps its message with the last result", () => {
    expect(render(lookup())).toContain("Run the test to see how many sample rows each lookup finds, and which are kept.");
    const failed = render(lookup(), { preview: { result, error: "Lookup otorisasi: The lookup didn't answer within 60 s. Raise its timeout under Lookups, or make the query faster (index the columns it matches on).", pending: false } });
    expect(failed).toContain("The lookup didn&#x27;t answer within 60 s.");
    expect(failed).toContain("The result below is from the last test that finished.");
    expect(failed).toContain("200 sample rows: 66 kept");
  });
});

describe("Count all rows under Test on the sample (owner, 3 Dec)", () => {
  it("a database source's step offers Count all rows with its limits and an optional business date; a file source's doesn't", () => {
    const html = render(lookup(), { count: { versionId: "v", businessDate: "", spec: spec(lookup()) } });
    expect(html).toContain(">All rows</h3>");
    expect(html).toContain("Count all rows</button>");
    expect(html).toContain("Reads every row of the source on the server, up to 200,000, through each lookup as a pull would. No rows are loaded.");
    expect(html).toContain('id="src-lookups-count-date"');
    expect(html).toContain("Empty: every date");
    // under the sample test's summary: after the Test on the sample button
    expect(html.indexOf("All rows")).toBeGreaterThan(html.indexOf("Test on the sample</button>"));
    expect(render(lookup())).not.toContain("Count all rows");
  });
});
