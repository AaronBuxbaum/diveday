import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { ledgerRowBoxClass } from "@/components/ui/ledger";
import { Bone, Pending } from "@/components/ui/pending";
import { StaffSectionTabsSkeleton } from "../_components/StaffSectionTabs";

/**
 * Body-shaped skeleton for Promos (design principle 1) — the discount-code list and Stripe status
 * lookups have no loading state to show meanwhile. Shaped to the page as ADR
 * 20260827-the-shops-shelves recomposed it: the "New code" door, then shelf labels over runs of
 * hairline rows.
 */
export default function PromosLoading() {
  return (
    <StaffPage width="full">
      <Pending>
        <ShopPageHeader pending eyebrow={false} titleWidth="w-32" description={false} />
        <StaffSectionTabsSkeleton section="money" />
        <Bone shape="control" className="mt-8 h-12 w-36" />
        <div className="mt-10 space-y-8">
          {[0, 1].map((shelf) => (
            <div key={shelf}>
              <div className="mb-2 flex h-4 items-center">
                <Bone className="h-3 w-20" />
              </div>
              {[0, 1].map((row) => (
                <div
                  key={row}
                  className={`flex min-h-13 items-center gap-3 py-3 ${ledgerRowBoxClass}`}
                >
                  <div className="min-w-0 flex-1">
                    <Bone className="h-6 w-40 max-w-full" />
                    <div className="mt-0.5 flex h-5 items-center">
                      <Bone className="h-3.5 w-56 max-w-full" />
                    </div>
                    <div className="mt-0.5 flex h-5 items-center">
                      <Bone className="h-3.5 w-72 max-w-full" />
                    </div>
                  </div>
                  <Bone shape="control" className="h-11 w-24 shrink-0" />
                </div>
              ))}
            </div>
          ))}
        </div>
      </Pending>
    </StaffPage>
  );
}
