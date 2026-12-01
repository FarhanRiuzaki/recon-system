// Detect with a hard deadline (spec 2026-12-01 §7.2): detectReport runs in a worker thread, never on the API's event
// loop; past `ms` the thread is ended and the detect answers that the sample couldn't be read in time.
import type { FILE_ENCODINGS } from "@starterkit/shared/sources";
import { ApiError } from "../../kernel/errors";
import type { ReportProposal, ReportSample } from "./report-detect";

/** How long a detect may take in its thread. */
export const DETECT_THREAD_MS = 10_000;

export async function detectBounded(sample: ReportSample, encoding: (typeof FILE_ENCODINGS)[number], ms = DETECT_THREAD_MS): Promise<ReportProposal> {
  const worker = new Worker(new URL("./report-detect-worker.ts", import.meta.url).href);
  let timer: Timer | undefined;
  try {
    return await new Promise<ReportProposal>((done, fail) => {
      timer = setTimeout(() => fail(new ApiError("bad_request", "The sample took too long to read as a report: its lines vary too much. Read it as delimited or fixed-width text, or pick another date's file.")), ms);
      worker.onmessage = (e: MessageEvent<{ ok: true; proposal: ReportProposal } | { ok: false; error: string }>) => {
        if (e.data.ok) done(e.data.proposal);
        else fail(new Error(`detect failed: ${e.data.error}`));
      };
      worker.onerror = () => fail(new Error("detect failed"));
      worker.postMessage({ sample, encoding });
    });
  } finally {
    clearTimeout(timer);
    worker.terminate();
  }
}
