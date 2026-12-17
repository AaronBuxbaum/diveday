import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { ledgerRowBoxClass } from "@/components/ui/ledger";
import { Bone, Pending } from "@/components/ui/pending";
import { StaffSectionTabsSkeleton } from "../_components/StaffSectionTabs";

/**
 * Body-shaped skeleton for the Orders day ledger (design principle 1; the shape it holds is ADR
 * 20260827-clearwater-surface-language decision 7).
 */
export default function OrdersIndexLoading() {
  return (
    <StaffPage width="full">
      <Pending>
        <ShopPageHeader pending eyebrow={false} titleWidth="w-32" description={false} actions />
        <StaffSectionTabsSkeleton section="money" />

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <Bone shape="control" className="h-12 w-full sm:w-80" />
          <Bone shape="control" className="h-12 w-36" />
          <Bone shape="control" className="h-12 w-40" />
        </div>

        <div className="mt-8 flex flex-col gap-9">
          {[0, 1].map((group) => (
            <div key={group}>
              <div className="mb-2.5 flex h-4 items-center justify-between gap-3">
                <Bone className="h-3 w-32" />
                <Bone className="h-3 w-28" />
              </div>
              {[0, 1, 2].map((row) => (
                <div key={row} className={`h-16.75 sm:h-13 ${ledgerRowBoxClass}`} />
              ))}
            </div>
          ))}
        </div>
      </Pending>
    </StaffPage>
  );
}
