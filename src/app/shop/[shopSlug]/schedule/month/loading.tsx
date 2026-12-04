import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { Bone, Pending } from "@/components/ui/pending";
import { ScheduleViewsSkeleton } from "../_components/ScheduleViews";

/** A month's shape: the header, the views, then five weeks of seven days. */
export default function ScheduleMonthLoading() {
  return (
    <Pending as={StaffPage} width="full">
      <ShopPageHeader pending titleWidth="w-48 max-w-full" description={false} />
      <ScheduleViewsSkeleton />
      <div className="mt-8 grid grid-cols-7 gap-px">
        {Array.from({ length: 35 }, (_, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: skeleton cells have no identity
          <Bone key={index} className="h-20" />
        ))}
      </div>
    </Pending>
  );
}
