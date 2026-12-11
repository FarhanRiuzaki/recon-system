"use client";

import Link from "next/link";
import { RouteTabs } from "@starterkit/ui/ds/navigation";
import { reportsHref } from "./use-reports";

/**
 * The views of the Reports menu: the reports made and the designs they are made from (owner's names, 11 Dec 2026),
 * and, for who may deliver reports or connect the space to a database (`connections`), what they reach outside the app.
 */
export function ReportsTabs({ spaceId, current, connections }: { spaceId: string; current: "files" | "templates" | "connections"; connections: boolean }) {
  return (
    <RouteTabs aria-label="Reports">
      <Link href={reportsHref(spaceId)} aria-current={current === "files" ? "page" : undefined}>Reports</Link>
      <Link href={reportsHref(spaceId, "/templates")} aria-current={current === "templates" ? "page" : undefined}>Report designs</Link>
      {connections && <Link href={reportsHref(spaceId, "/connections")} aria-current={current === "connections" ? "page" : undefined}>Connections</Link>}
    </RouteTabs>
  );
}
