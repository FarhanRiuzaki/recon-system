import type { Section } from "@/components/route-skeleton";

// Loading shapes of the Import screens: imported by each route's loading.tsx and by the screen itself (LoadingShape),
// kept apart so a loading.tsx never pulls a screen's code into the route's first load. Heights at the 1440 px reference.

/**
 * /imports/monitoring: the header, the date summary beside Needs attention, the recons table, the
 * two sections of feeds outside it, today's arrivals and, last, the connections.
 */
export const MONITORING_SHAPE: readonly Section[] = [
  { kind: "header", h: 50 },
  { kind: "panels", panels: [[6, 340], [6, 340]] },
  { kind: "table", chrome: 144, rows: "page", rowHeight: 60 },
  { kind: "panels", panels: [[6, 180], [6, 180]] },
  { kind: "panels", panels: [[12, 320]] },
  { kind: "panels", panels: [[12, 300]] },
];
/** /imports/monitoring/[feedId]: the header, the month calendar, punctuality beside the recons, then the logs table. */
export const FEED_MONITOR_SHAPE: readonly Section[] = [
  { kind: "header", h: 68 },
  { kind: "panels", panels: [[12, 560]] },
  { kind: "panels", panels: [[6, 260], [6, 260]] },
  { kind: "table", chrome: 144, rows: "page", rowHeight: 44 },
];
/** /imports/feeds: the header and the feeds table. */
export const FEEDS_SHAPE: readonly Section[] = [{ kind: "header", h: 50 }, { kind: "table", chrome: 144, rows: "page", rowHeight: 52 }];
/** /imports/feeds/[feedId]: the header, the section tabs, the setup steps and the settings form. */
export const FEED_FORM_SHAPE: readonly Section[] = [
  { kind: "header", h: 50 },
  { kind: "bar", h: 40 },
  { kind: "panels", panels: [[12, 220]] },
  { kind: "panels", panels: [[12, 520]] },
];
/** /imports/feeds/new: the header, then the wizard's first step (as a new source's). */
export const NEW_FEED_SHAPE: readonly Section[] = [{ kind: "header", h: 68 }, { kind: "panels", panels: [[12, 640]] }];
