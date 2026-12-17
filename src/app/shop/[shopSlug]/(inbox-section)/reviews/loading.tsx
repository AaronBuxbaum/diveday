import { placeholders } from "@/components/ui/by-place";
import { LedgerRow } from "@/components/ui/ledger";
import { Bone, Pending } from "@/components/ui/pending";

/**
 * Body-shaped skeleton for Reviews (design principle 1): the aggregate line under the title, then
 * the worklist group and the published run beneath it, as hairline rows on the page rather than a
 * stack of cards — the shape ADR 20260827-people-not-lists gave this page.
 */
function LedgerRows({ count, quote }: { count: number; quote: "h-6" | "h-5" }) {
  return (
    <div className="mt-2">
      {placeholders(count, () => (
        <LedgerRow
          as="div"
          stacked
          pad="lg"
          trailing={<Bone shape="control" className="h-11 w-28" />}
        >
          <Bone className="h-6 w-24" />
          <Bone className={`mt-1 ${quote} w-full max-w-md`} />
          <Bone className="mt-1 h-4 w-56 max-w-full" />
        </LedgerRow>
      ))}
    </div>
  );
}

export default function ReviewsLoading() {
  return (
    <Pending>
      <div className="mb-6 flex justify-end">
        <Bone className="h-11 w-36" />
      </div>
      <div className="space-y-10">
        <div>
          <Bone className="h-4 w-40" />
          <LedgerRows count={2} quote="h-6" />
        </div>
        <div>
          <Bone className="h-4 w-32" />
          <LedgerRows count={4} quote="h-5" />
        </div>
      </div>
    </Pending>
  );
}
