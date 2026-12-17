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

/** **The shop home is the day's spine** (ADR 20260827-clearwater-surface-language, decision 4). */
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
