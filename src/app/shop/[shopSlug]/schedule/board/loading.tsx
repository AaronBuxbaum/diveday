import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { byPlace, placeholders } from "@/components/ui/by-place";
import { Bone, Pending } from "@/components/ui/pending";
import { ScheduleViewsSkeleton } from "../_components/ScheduleViews";
import {
  WEEK_DAY_GRID_CLASS,
  WEEK_EMPTY_DAY_CLASS,
  WEEK_ROW_BOX_CLASS,
} from "./_components/week-geometry";

/**
 * How many departures each of the skeleton's seven days draws: a week with
 * some days full and some empty, as a real one is.
 */
const DEPARTURES_PER_DAY = [1, 2, 0, 1, 0, 2, 0];

/** Content-shaped skeleton for the schedule board. */
export default function ScheduleBoardLoading() {
  return (
    <StaffPage width="full">
      <Pending>
        <ShopPageHeader pending eyebrow={false} titleWidth="w-48" description={false} actions={2} />
        <ScheduleViewsSkeleton />
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <Bone shape="control" className="size-12" />
              <Bone shape="control" className="size-12" />
              <Bone className="ms-2 h-5 w-40" />
            </div>
            <div className="flex h-5 items-center">
              <Bone className="h-3.5 w-24" />
            </div>
          </div>
          {byPlace(DEPARTURES_PER_DAY, (departures) => (
            <div className="border-b border-border">
              <div className={WEEK_DAY_GRID_CLASS}>
                <div className="py-2">
                  <div className="flex min-h-8 items-center gap-1.5">
                    <div className="flex h-8 w-8 shrink-0 items-center">
                      <Bone className="h-3 w-8" />
                    </div>
                    <div className="flex h-7 items-center">
                      <Bone className="h-5 w-6" />
                    </div>
                  </div>
                </div>
                <div className="min-w-0">
                  {departures === 0 ? (
                    // "No boats", on the first line the departures use.
                    <div className={WEEK_EMPTY_DAY_CLASS}>
                      <Bone className="h-3.5 w-16" />
                      <Bone className="h-3.5 w-10" />
                    </div>
                  ) : (
                    placeholders(departures, () => (
                      <div className={WEEK_ROW_BOX_CLASS}>
                        <div className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 md:grid-cols-[4.75rem_minmax(0,1fr)_auto]">
                          <div className="col-start-1 row-start-1 flex min-h-8 items-center">
                            <Bone className="h-4 w-16" />
                          </div>
                          <div className="col-span-full row-start-2 md:col-span-1 md:col-start-2 md:row-start-1 md:pt-1">
                            <div className="flex h-6 items-center">
                              <Bone className="h-4 w-56 max-w-full" />
                            </div>
                            <div className="mt-0.5 flex h-5 items-center">
                              <Bone className="h-3.5 w-40 max-w-full" />
                            </div>
                          </div>
                          <div className="col-start-2 row-start-1 flex min-h-8 items-center gap-2 md:col-start-3">
                            <Bone shape="pill" className="hidden h-1.5 w-16 sm:block" />
                            <Bone className="h-3.5 w-12" />
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                  {departures === 0 ? null : (
                    <div className="flex h-9 items-center px-2 pb-1">
                      <Bone className="h-3.5 w-10" />
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      </Pending>
    </StaffPage>
  );
}
