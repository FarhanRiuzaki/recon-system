import { RouteSkeleton } from "@/components/route-skeleton";
import { MONITORING_SHAPE } from "@/features/imports/shapes";

/** Loading shape of /imports/monitoring. */
export default function Loading() {
  return <RouteSkeleton sections={MONITORING_SHAPE} />;
}
