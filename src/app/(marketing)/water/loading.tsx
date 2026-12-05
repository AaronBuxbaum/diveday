import { MarketingFooterFallback } from "@/components/MarketingFooter";
import { SkeletonLineBars } from "@/components/ShopPageHeader";

/** The area list while the locale arrives: the title, its line, and the ruled rows. */
export default function WaterIndexLoading() {
  return (
    <div className="flex flex-1 flex-col">
      <main className="mx-auto w-full max-w-xl flex-1 px-6 py-12 sm:py-16">
        <SkeletonLineBars lines={1} height="h-9" width="w-56" />
        <div className="mt-2">
          <SkeletonLineBars lines={{ base: 3, sm: 2 }} height="h-6" width="w-full" />
        </div>
        <div className="-mx-2 mt-14 divide-y divide-border border-y border-border">
          {["first", "second", "third"].map((row) => (
            <div key={row} className="px-2 py-4">
              <SkeletonLineBars lines={1} height="h-6" width="w-40" />
            </div>
          ))}
        </div>
      </main>
      <MarketingFooterFallback />
    </div>
  );
}
