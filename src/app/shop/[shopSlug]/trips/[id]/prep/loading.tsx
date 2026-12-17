import { Pending } from "@/components/ui/pending";
import { TripPageHeaderSkeleton } from "../_components/TripPageHeader";
import { PrepBodySkeleton } from "./_components/PrepBodySkeleton";

/** Checklist-shaped skeleton for trip prep. */
export default function TripPrepLoading() {
  return (
    <Pending>
      <TripPageHeaderSkeleton titleLines={{ base: 2, sm: 1 }} />
      <PrepBodySkeleton className="space-y-10" />
    </Pending>
  );
}
