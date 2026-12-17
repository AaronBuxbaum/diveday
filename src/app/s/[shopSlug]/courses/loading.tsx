import { SHOP_MAIN_CLASS } from "@/app/s/[shopSlug]/_components/shop-main";
import { ShopPageHeader, SkeletonLineBars } from "@/components/ShopPageHeader";
import { Bone, Pending } from "@/components/ui/pending";
import { segmentedTrackClass } from "@/components/ui/segmented";

/**
 * Catalog-shaped skeleton for the diver-facing course list (design principle 1): the header block,
 * the agency tabs, then a group's label over the hairline ledger the catalog renders — rows of a
 * thumbnail beside the title, pitch and fact line, with a price on the right.
 */
export default function PublicCoursesLoading() {
  return (
    <main className={SHOP_MAIN_CLASS}>
      <Pending>
        <ShopPageHeader
          pending
          eyebrow={false}
          titleWidth="w-48"
          description
          descriptionIsCaption
          descriptionWidth="w-full max-w-2xl"
          descriptionLines={{ base: 2, sm: 1 }}
        />
        <div className="mb-8 grid gap-6 sm:grid-cols-3">
          {[0, 1, 2].map((door) => (
            <div key={door} className="border-t border-border pt-4">
              <Bone className="my-2 h-7 w-40 max-w-full" />
              <Bone className="h-6 w-44 max-w-full" />
              <Bone className="my-3 h-5 w-48 max-w-full" />
            </div>
          ))}
        </div>
        <div className={`${segmentedTrackClass} mt-6 w-fit`}>
          {[0, 1, 2].map((tab) => (
            <div key={tab} className="h-11 w-12" />
          ))}
        </div>
        <div className="mt-8">
          <Bone className="h-4 w-24" />
          <div className="-mx-2 mt-2 divide-y divide-border border-y border-border">
            {[0, 1, 2, 3].map((row) => (
              <div key={row} className="flex gap-4 px-2 py-5">
                <Bone shape="inset" className="size-16 shrink-0" />
                <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:justify-between sm:gap-6">
                  <div className="min-w-0 flex-1">
                    <Bone className="h-7 w-56 max-w-full" />
                    <div className="mt-1">
                      <SkeletonLineBars
                        lines={{ base: 2, sm: 1 }}
                        height="h-5"
                        width="w-full max-w-md"
                      />
                    </div>
                    <Bone className="mt-2 h-5 w-44 max-w-full" />
                  </div>
                  <Bone className="h-6 w-16 shrink-0" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </Pending>
    </main>
  );
}
