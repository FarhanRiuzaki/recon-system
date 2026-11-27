import { RouteSkeleton } from "@/components/route-skeleton";
import { NEW_FEED_SHAPE } from "@/features/imports/shapes";

/** Loading shape of /imports/feeds/new: the wizard (its header, then the step). */
export default function Loading() {
  return <RouteSkeleton sections={NEW_FEED_SHAPE} />;
}
