import { describe, expect, it } from "vitest";
import { DEDUPE_KEY_DEADLINE_MS, inboxDeadlineMs, SOURCE_DELETE_DEADLINE_MS, isReportSample, LOOKUP_TEST_DEADLINE_MS, REPORT_DETECT_DEADLINE_MS } from "./body-limit";
import { LOOKUP_TEST_SECONDS } from "./lookups";

describe("an Import report sample upload", () => {
  it("is the one imports path streamed past the 64 KB limit, with the 5-minute deadline", () => {
    expect(isReportSample("/v1/imports/report-sample?size=10&head=4")).toBe(true);
    expect(isReportSample("/v1/imports/report-sample/x")).toBe(false);
    expect(isReportSample("/v1/imports/file-detect/report")).toBe(false);
    expect(inboxDeadlineMs("POST", "/v1/imports/report-sample?size=1")).toBe(300_000);
    expect(inboxDeadlineMs("GET", "/v1/imports/report-sample")).toBeNull();
  });

  it("a report detect from a file server waits a minute in the web; other imports calls keep the default", () => {
    expect(inboxDeadlineMs("POST", "/v1/imports/file-detect/report")).toBe(60_000);
    expect(inboxDeadlineMs("POST", "/v1/imports/feeds/0193b6a2-0000-7000-8000-000000000000/detect/report")).toBe(60_000);
    expect(inboxDeadlineMs("POST", "/v1/imports/feeds/0193b6a2-0000-7000-8000-000000000000/run")).toBeNull();
    expect(inboxDeadlineMs("GET", "/v1/imports/file-detect")).toBeNull();
  });

  it("a read that may download a date's zip (detect, members, preview) waits the same minute", () => {
    for (const p of ["/v1/imports/file-detect", "/v1/imports/file-members", "/v1/imports/feeds/preview", "/v1/imports/feeds/0193b6a2-0000-7000-8000-000000000000/detect",
      "/v1/imports/feeds/0193b6a2-0000-7000-8000-000000000000/members", "/v1/imports/feeds/0193b6a2-0000-7000-8000-000000000000/file-preview"]) expect(inboxDeadlineMs("POST", p), p).toBe(60_000);
  });
});

describe("Change dedupe key (owner, 7 Dec: 48 s on 4.3M rows, past the default 10 s, answered 500 while it succeeded)", () => {
  it("the PUT waits 4 minutes in the web; the table's other calls keep the default", () => {
    const F = "0193b6a2-0000-7000-8000-000000000000";
    expect(DEDUPE_KEY_DEADLINE_MS).toBe(240_000);
    expect(inboxDeadlineMs("PUT", `/v1/imports/feeds/${F}/table/dedupe`)).toBe(DEDUPE_KEY_DEADLINE_MS);
    expect(inboxDeadlineMs("POST", `/v1/imports/feeds/${F}/table/dedupe`)).toBeNull();
    expect(inboxDeadlineMs("PUT", `/v1/imports/feeds/${F}/table/dedupe/x`)).toBeNull();
    expect(inboxDeadlineMs("POST", `/v1/imports/feeds/${F}/table/revisions`)).toBeNull();
  });
});

describe("Delete source (owner, 7 Dec: its records, raw rows and pulls go with it in one transaction)", () => {
  it("the DELETE waits 4 minutes in the web; the source's other calls keep the default", () => {
    const S = "0193b6a2-0000-7000-8000-00000000000a", P = `/v1/spaces/0193b6a2-0000-7000-8000-000000000001/sources/${S}`;
    expect(SOURCE_DELETE_DEADLINE_MS).toBe(240_000);
    expect(inboxDeadlineMs("DELETE", P)).toBe(SOURCE_DELETE_DEADLINE_MS);
    expect(inboxDeadlineMs("GET", P)).toBeNull();
    expect(inboxDeadlineMs("DELETE", `${P}/shares/0193b6a2-0000-7000-8000-000000000002`)).toBeNull();
  });
});

describe("a source version's preview (Test on the sample runs the lookups)", () => {
  const S = "0193b6a2-0000-7000-8000-00000000000a", V = "0193b6a2-0000-7000-8000-00000000000b";
  it("waits 60 s in the web, as the report detect routes, the minute a lookup query may take there; the version's other calls keep the default", () => {
    expect(inboxDeadlineMs("POST", `/v1/spaces/${S}/sources/${S}/versions/${V}/preview`)).toBe(60_000);
    expect(LOOKUP_TEST_DEADLINE_MS).toBe(REPORT_DETECT_DEADLINE_MS);
    expect(LOOKUP_TEST_DEADLINE_MS).toBe(LOOKUP_TEST_SECONDS * 1000);
    expect(inboxDeadlineMs("PATCH", `/v1/spaces/${S}/sources/${S}/versions/${V}`)).toBeNull();
    expect(inboxDeadlineMs("GET", `/v1/spaces/${S}/sources/${S}/versions/${V}/preview`)).toBeNull();
    expect(inboxDeadlineMs("POST", `/v1/spaces/${S}/sources/${S}/versions/${V}/submit`)).toBeNull();
    expect(inboxDeadlineMs("POST", `/v1/spaces/${S}/sources/${S}/versions/${V}/preview/x`)).toBeNull();
  });
});
