import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { ledgerRowBoxClass } from "@/components/ui/ledger";
import { Bone, Pending } from "@/components/ui/pending";

/**
 * Body-shaped skeleton for the Divers roster (design principle 1): the chip search line, the chip
 * row, and two letter groups of hairline rows — the shape the ledger lands in (ADR
 * 20260827-people-not-lists, decision 2), so a navigation into the roster does not jump when the
 * real page arrives.
 */
export default function DiversLoading() {
  return (
    // `full`, to match the page it stands in for: the ledger's width, and the shop home's.
    <StaffPage width="full">
      <Pending>
        <ShopPageHeader pending titleWidth="w-56" description={false} eyebrow={false} />
        <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex w-full items-center gap-2 sm:w-auto">
            <Bone shape="control" className="h-12 min-w-0 flex-1 sm:w-80 sm:flex-none" />
            <Bone shape="control" className="h-12 w-32 shrink-0" />
          </div>
          <Bone className="my-0.5 h-4 w-24" />
        </div>
        <div className="mt-3 flex gap-2 max-sm:overflow-hidden sm:flex-wrap">
          {[0, 1, 2, 3].map((i) => (
            <Bone shape="pill" key={i} className="h-11 w-28 shrink-0" />
          ))}
        </div>
        <div className="mt-8 flex flex-col gap-7">
          {[0, 1].map((group) => (
            <div key={group}>
              <Bone className="h-4 w-6" />
              <div className="mt-2">
                {[0, 1, 2].map((row) => (
                  <div key={row} className={`flex min-h-13 items-center py-2 ${ledgerRowBoxClass}`}>
                    <div className="flex h-12 min-w-0 flex-1 flex-col justify-center gap-2 sm:h-6">
                      <Bone className="h-4 w-44 max-w-[60%]" />
                      <Bone className="h-3 w-32 max-w-[45%] sm:hidden" />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </Pending>
    </StaffPage>
  );
}
