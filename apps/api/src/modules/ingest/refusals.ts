// Connection refusals met by source pulls, for Import Monitoring's Connections panel (spec 2026-11-30 §6.9). Pulls are
// space data; Monitoring is global, so it gets only counts for one host and database, across every space, from the
// owner's recon_pull_refusals (drizzle/0088).
import { sql } from "drizzle-orm";
import { db, type Tx } from "../../kernel/db";
import type { DbTarget } from "../../kernel/db-retry";

/** Pulls and the connection attempts refused before they got in, over one window. */
export type PullWindow = { pulls: number; refused: number };
export type PullRefusals = { lastHour: PullWindow; day: PullWindow; week: PullWindow; lastRefusedAt: Date | null };

const NONE: PullRefusals = { lastHour: { pulls: 0, refused: 0 }, day: { pulls: 0, refused: 0 }, week: { pulls: 0, refused: 0 }, lastRefusedAt: null };

/** The pulls of every space that connected to `target`, over the hour, day and week up to `at`; zeros for an unnamed target. */
export async function pullRefusals(target: DbTarget, at: Date, on: Tx = db): Promise<PullRefusals> {
  if (!target.host || !target.database) return NONE;
  const [r] = await on.select({
    p1: sql<number>`pulls_1h`, r1: sql<number>`refused_1h`, p24: sql<number>`pulls_24h`, r24: sql<number>`refused_24h`,
    p7: sql<number>`pulls_7d`, r7: sql<number>`refused_7d`, last: sql<string | null>`last_refused_at`,
  }).from(sql`recon_pull_refusals(${target.host}::text, ${target.database}::text, ${at.toISOString()}::timestamptz)`);
  if (!r) return NONE;
  return {
    lastHour: { pulls: Number(r.p1), refused: Number(r.r1) }, day: { pulls: Number(r.p24), refused: Number(r.r24) },
    week: { pulls: Number(r.p7), refused: Number(r.r7) }, lastRefusedAt: r.last ? new Date(r.last) : null,
  };
}
