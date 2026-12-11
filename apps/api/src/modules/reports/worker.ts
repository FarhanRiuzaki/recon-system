// The reports module's jobs and its janitor part: a file is made (make.ts), then an automatic one is handed to its
// send; a send is one upload try (delivery.ts).
import type { Tx } from "../../kernel/db";
import { type JobHandler, QUEUES } from "../../kernel/jobs";
import { reviveSends, sendFile, sendIfAuto } from "./delivery";
import { makeFile, purgeReportFiles } from "./make";

export const reportsHandlers = (on: Tx): Partial<Record<(typeof QUEUES)[keyof typeof QUEUES], JobHandler>> => ({
  [QUEUES.reportsMake]: async (job) => {
    const d = job.data as { spaceId: string; fileId: string };
    await makeFile(on, d.spaceId, d.fileId);
    await sendIfAuto(on, d.spaceId, d.fileId);
  },
  [QUEUES.reportsSend]: async (job) => {
    const d = job.data as { spaceId: string; sendId: string };
    await sendFile(on, d.spaceId, d.sendId);
  },
});

/** The janitor: files past retention and leftovers on disk, then sends a dead worker left behind. */
export async function purgeReports(on: Tx, now = Date.now()): Promise<{ report_files: number }> {
  const out = await purgeReportFiles(on, now);
  await reviveSends(on, now);
  return out;
}
