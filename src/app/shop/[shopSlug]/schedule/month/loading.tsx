import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { placeholders } from "@/components/ui/by-place";
import { Bone, Pending } from "@/components/ui/pending";
import { ScheduleViewsSkeleton } from "../_components/ScheduleViews";

/** A month's shape: the header, the views, then five weeks of seven days. */
export default function ScheduleMonthLoading() {
  return (
    <Pending as={StaffPage} width="full">
      <ShopPageHeader pending titleWidth="w-48 max-w-full" description={false} />
      <ScheduleViewsSkeleton />
      <div className="mt-8 grid grid-cols-7 gap-px">
        {placeholders(35, () => (
          <Bone className="h-20" />
        ))}
      </div>
    </Pending>
  );
}
