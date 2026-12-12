import { type ComponentProps, Suspense } from "react";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { TodaySkeleton } from "@/app/shop/[shopSlug]/_components/today/TodaySkeleton";
import { FlashParams } from "@/components/FlashParams";
import { CallPanelSlot } from "./_components/call/CallPanelSlot";
import type { StaffPageBodyProps } from "./_components/declare-staff-page";
import { TodayBody } from "./_components/today/TodayBody";

type ShopHomeSearch = {
  created?: string;
  series?: string;
  reset?: string;
  email?: string;
  notice?: string;
  noted?: string;
  /** Today's arrival lookup (`ArrivalLookup`). */
  q?: string;
} & Awaited<ComponentProps<typeof CallPanelSlot>["searchParams"]>;

/**
 * **The shop home is the day's spine** (ADR 20260827-clearwater-surface-language, decision 4).
 *
 * Two questions, in order, exactly as before: can the boats leaving today
 * sail, and who needs me before they do? What changed is where the answer
 * renders. There used to be two views over one set of evidence — ranked by
 * urgency, or grouped by the departure each job held up — selected by `?view=`
 * and switched by a control on the queue. Both are gone. Today's departures
 * are stations in clock order, each carrying its own work, and anything bound
 * to no boat pools under one desk group; tomorrow and the rest of the week
 * collapse to one row each.
 *
 * The ADR rejected a view (or phase) control outright: the clock already
 * knows. A `?view=` therefore no longer selects anything and is not read here
 * — a request carrying one is redirected to the bare home by `src/proxy.ts`,
 * while `?call=1` opens the Add a booking panel above the day.
 */
export async function ShopPageBody({
  surface: { session, db, shop },
  params: { shopSlug },
  searchParams,
}: StaffPageBodyProps<{ shopSlug: string }, ShopHomeSearch>) {
  const { created, series, reset, email, notice, noted, q } = searchParams;
  const seriesCount = series ? Number.parseInt(series, 10) : 0;

  return (
    <StaffPage width="full">
      <FlashParams params={["created", "series", "reset", "email", "notice", "noted"]} />
      <CallPanelSlot
        session={session}
        shopSlug={shopSlug}
        searchParams={Promise.resolve(searchParams)}
      />
      {/* The queue join is the one real wait on this page; a content-shaped
          fallback keeps a cold nav from reading as a blank hang (principle 1). */}
      <Suspense fallback={<TodaySkeleton />}>
        <TodayBody
          session={session}
          db={db}
          shop={shop}
          shopSlug={shopSlug}
          created={created}
          seriesCount={seriesCount}
          reset={reset}
          email={email}
          notice={notice}
          noted={noted}
          arrivalQuery={q?.trim() ?? ""}
        />
      </Suspense>
    </StaffPage>
  );
}
