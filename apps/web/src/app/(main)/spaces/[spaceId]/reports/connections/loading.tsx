import { RouteSkeleton } from "@/components/route-skeleton";
import { REPORT_CONNECTIONS_SHAPE } from "@/features/reports/shapes";

export default function Loading() {
  return <RouteSkeleton sections={REPORT_CONNECTIONS_SHAPE} />;
}
