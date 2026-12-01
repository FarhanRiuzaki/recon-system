// Detect in a worker thread (report-detect-run.ts): the sample's proposal computed off the API's event loop, so a large
// or irregular sample can't stall other requests; the thread is ended when it takes longer than its deadline.
import type { FILE_ENCODINGS } from "@starterkit/shared/sources";
import { detectReport, type ReportSample } from "./report-detect";

declare const self: Worker;
self.onmessage = (e: MessageEvent<{ sample: ReportSample; encoding: (typeof FILE_ENCODINGS)[number] }>) => {
  try {
    self.postMessage({ ok: true, proposal: detectReport(e.data.sample, e.data.encoding) });
  } catch (err) {
    self.postMessage({ ok: false, error: (err as Error).name });
  }
};
