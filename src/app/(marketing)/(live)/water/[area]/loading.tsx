import { MarketingFooterFallback } from "@/components/MarketingFooter";
import { SkeletonLineBars } from "@/components/ShopPageHeader";
import { Bone, Pending } from "@/components/ui/pending";

/** An area page while the numbers arrive: the heading, four reading tiles, and one list. */
export default function WaterAreaLoading() {
  return (
    <div className="flex flex-1 flex-col">
      <main className="mx-auto w-full max-w-3xl flex-1 px-6 py-12 sm:py-16">
        <Pending>
          <SkeletonLineBars lines={1} height="h-5" width="w-32" />
          <div className="mt-1">
            <SkeletonLineBars lines={1} height="h-9" width="w-48" />
          </div>
          <div className="mt-2">
            <SkeletonLineBars lines={1} height="h-6" width="w-72" />
          </div>
          <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {["wind", "seas", "water", "tides"].map((tile) => (
              <Bone key={tile} className="h-24 rounded-xl" />
            ))}
          </div>
          <Bone className="mt-10 h-40 w-full rounded-xl" />
        </Pending>
      </main>
      <MarketingFooterFallback />
    </div>
  );
}
