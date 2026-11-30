import { RouteSkeleton } from "@/components/route-skeleton";
import { RECON_CATEGORIES_SHAPE } from "@/features/recon/shapes";

/** Loading shape of /recon-categories. */
export default function Loading() {
  return <RouteSkeleton sections={RECON_CATEGORIES_SHAPE} />;
}
