import type { Section } from "@/components/route-skeleton";

// Loading shapes of the Import screens: imported by each route's loading.tsx and by the screen itself (LoadingShape),
// kept apart so a loading.tsx never pulls a screen's code into the route's first load. Heights at the 1440 px reference.

/** /imports/monitoring: the header, the Today tray of 4, the schedulers card, the date grid and the feed logs table. */
export const MONITORING_SHAPE: readonly Section[] = [
  { kind: "header", h: 50 },
  { kind: "kpi", h: 104, count: 4 },
  { kind: "panels", panels: [[12, 220]] },
  { kind: "panels", panels: [[12, 260]] },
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
