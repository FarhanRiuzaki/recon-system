// Which runs a rollback undoes (owner, 8 Dec: a recon that checks unmatch only on its own day rolls back that date
// alone). A run reads a window of business dates: its own (from–to) and, through carry over, the days before them
// (`carry` days; null = "always", every date before). Rolling back run x undoes what it did in its window, so a later
// run that read any date of that window may have paired, or left, items the rollback changes: it is undone too, and
// what it read joins the dates in question. A later run whose window touches none of them stands: with "only on its
// own day" (carry 0) the runs of other dates never read x's items. Pure: the API's request and job, and the run
// history's preview, share it.
import { shiftDate } from "@starterkit/ui/lib/format";

/** A live run as a rollback weighs it: its dates and its version's carry over (null = always). */
export type RollbackRun = { id: string; from: string; to: string; carry: number | null };

/** The dates a run reads: its own and its carry over before them; `lo` null = every date before `hi`. */
const windowOf = (r: RollbackRun): { lo: string | null; hi: string } => ({ lo: r.carry === null ? null : shiftDate(r.from, -r.carry), hi: r.to });
const touches = (a: { lo: string | null; hi: string }, b: { lo: string | null; hi: string }) => (a.lo === null || a.lo <= b.hi) && (b.lo === null || b.lo <= a.hi);

/**
 * The runs rolling back `runs[0]` undoes, oldest first: it, then each later run (`runs` = it and the live runs started
 * after it, oldest first) whose window touches the window of one already in, as each joins.
 */
export function rollbackRuns<T extends RollbackRun>(runs: readonly T[]): T[] {
  const [x, ...later] = runs;
  if (!x) return [];
  const taken = [x];
  const read = [windowOf(x)];
  for (const r of later) {
    const w = windowOf(r);
    if (!read.some((d) => touches(d, w))) continue;
    taken.push(r);
    read.push(w);
  }
  return taken;
}

/** The dates their rerun matches again: from the first run's start to the last one's end. */
export const rerunRange = (runs: readonly Pick<RollbackRun, "from" | "to">[]) => ({
  from: runs.reduce((d, r) => (r.from < d ? r.from : d), runs[0]!.from),
  to: runs.reduce((d, r) => (r.to > d ? r.to : d), runs[0]!.to),
});
