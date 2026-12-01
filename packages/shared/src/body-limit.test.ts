import { describe, expect, it } from "vitest";
import { inboxDeadlineMs, isReportSample } from "./body-limit";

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
