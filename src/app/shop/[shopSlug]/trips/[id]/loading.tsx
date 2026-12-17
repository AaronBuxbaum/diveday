import { SectionCard } from "@/components/ui/card";
import { Bone, Pending } from "@/components/ui/pending";
import { TripPageHeaderSkeleton } from "./_components/TripPageHeader";

/** Body-shaped skeleton for the departure (design principle 1). */
export default function TripSurfaceLoading() {
  return (
    <Pending data-trip-loading="" className="space-y-10">
      <TripPageHeaderSkeleton className="" showBack={false} />
      <div>
        <SectionCard as="div" pending padding="none" className="h-80" />
        <Bone className="mt-6 h-11 w-44" />
      </div>
    </Pending>
  );
}
