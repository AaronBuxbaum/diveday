import { canPerson } from "@/db/accounts/authz";
import { isOrientationDismissed } from "@/db/accounts/user-accounts";
import type { AppDb } from "@/db/client";
import { shopStripeAccountForRender } from "@/db/money/stripe-accounts";
import { shopRenderFacts } from "@/db/shop-setup/shop-render-facts";
import type { shopByIdCached } from "@/db/shop-setup/shops";
import { sharedInHorizonReadiness } from "@/features/boarding/blockers";
import { readArrivalLookup } from "@/features/boarding/check-in";
import { shopFirstBooking } from "@/features/bookings/first-booking";
import { shopCrewTarget } from "@/features/crew-and-boats/crew-schedule";
import { shopClock } from "@/features/day/shop-clock";
import { listFreshFormDrafts } from "@/features/platform/form-drafts";
import { seasonScale } from "@/features/reports/season-scale";
import { firstRunFrom, readFirstRun } from "@/features/shop-setup/first-run";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { Role } from "@/lib/accounts/authz";
import { seasonStartInstant } from "@/lib/reports/season";
import { shopDayBounds } from "@/lib/time/zoned";
import { assembleEveningClose, type DayCloseoutState, tomorrowNoon } from "./closeout";
import { getDayCloseout, listHeadCountCloses, shopHasSailedBefore } from "./closeout-reader";
import { readDayMoney } from "./day-money";
import { roleLensFor } from "./today";
import { getShopDayDepartures } from "./today-departure-reads";
import { getTodayWork } from "./today-reader";

export { canAcceptPayments } from "@/db/money/stripe-accounts";
export { daySummaryBlocked } from "@/features/boarding/blockers";

function assembleTodayEveningClose(
  closeout: Pick<DayCloseoutState, "departures" | "tomorrow" | "carryover">,
  now: Date,
) {
  return assembleEveningClose(closeout.departures, now, closeout.tomorrow, closeout.carryover);
}

export type HomeShop = NonNullable<Awaited<ReturnType<typeof shopByIdCached>>>;

/** Reads needing only the shop, the reader and the clock; the second wave needs their answers. */
async function readTodayFirstWave({
  db,
  shop,
  personId,
  now,
  arrivalQuery,
  orientationRole,
  season,
}: {
  db: AppDb;
  shop: HomeShop;
  personId: string;
  now: Date;
  arrivalQuery: string;
  orientationRole: string | null;
  season: { month: number; day: number };
}) {
  const [
    freshDrafts,
    canReadShopMoney,
    evidence,
    { rows: arrivalRows, counterOpen, elsewhere: arrivalElsewhereRows },
    closeout,
    renderFacts,
    stripeAccount,
    firstBookingRead,
    scale,
    orientationDismissed,
    firstRunReads,
  ] = await Promise.all([
    listFreshFormDrafts(db, shop.id, personId, now),
    // Who may read the shop's money, asked live: the JWT's roles are snapshotted at sign-in, so a demoted manager would keep seeing owed-refund rows. Gates the queue's money rows, the close-out's, and the takings.
    canPerson(db, shop.id, personId, "viewShopReports"),
    // One readiness pass shared by both shop-day reads; it costs about ten queries.
    sharedInHorizonReadiness(db, shop.id, now),
    readArrivalLookup(db, shop.id, arrivalQuery, now),
    getDayCloseout(db, { shopId: shop.id, timeZone: shop.timezone, now, loadOutShop: shop }),
    // Facts shared with the chrome (`shopRenderFacts`); a demo shop sits out.
    shop.isDemo ? null : shopRenderFacts(db, shop.id),
    shop.isDemo ? null : shopStripeAccountForRender(db, shop.id),
    shop.isDemo ? null : shopFirstBooking(db, shop.id, now),
    seasonScale(db, shop.id, shop.timezone, seasonStartInstant(now, shop.timezone, season), now),
    orientationRole === null ? true : isOrientationDismissed(db, { shopId: shop.id, personId }),
    // The setup checklist stands until every step is done or the owner hides it (desk-ops-01).
    shop.isDemo || shop.setupHiddenAt ? null : readFirstRun(db, shop.id),
  ]);
  const shopTripCount = renderFacts?.tripCount ?? null;
  const everTakenAnOrder = renderFacts?.everTakenAnOrder ?? true;
  return {
    freshDrafts,
    canReadShopMoney,
    evidence,
    arrivalRows,
    counterOpen,
    arrivalElsewhereRows,
    closeout,
    shopTripCount,
    stripeAccount,
    everTakenAnOrder,
    firstBookingRead,
    scale,
    orientationDismissed,
    firstRunReads,
  };
}

/**
 * The queue beside the closing reads. Tomorrow is read only as its cards (`getShopDayDepartures`): its jobs are today's queue re-filed, so a job is counted once.
 * The log permission is checked against the database so a demotion takes effect at once.
 */
async function readTodaySecondWave({
  db,
  shop,
  shopSlug,
  personId,
  roles,
  now,
  lens,
  t,
  locale,
  canReadShopMoney,
  evidence,
  eveningClose,
  dayBounds,
}: {
  db: AppDb;
  shop: HomeShop;
  shopSlug: string;
  personId: string;
  roles: Parameters<typeof getTodayWork>[1]["roles"];
  now: Date;
  lens: ReturnType<typeof roleLensFor>;
  t: StaffTranslator;
  locale: string;
  canReadShopMoney: boolean;
  evidence: Awaited<ReturnType<typeof sharedInHorizonReadiness>>;
  eveningClose: ReturnType<typeof assembleEveningClose>;
  dayBounds: ReturnType<typeof shopDayBounds>;
}) {
  const closingStations = [
    ...eveningClose.stations,
    ...(eveningClose.carryover ? [eveningClose.carryover] : []),
  ];
  const [work, tomorrowDepartures, headCountCloses, sailedBefore, dayMoney] = await Promise.all([
    getTodayWork(db, {
      shopId: shop.id,
      shopSlug,
      clock: shopClock(shop, now),
      personId: lens ? personId : undefined,
      t,
      locale,
      // Owner/manager chores, same gate as Reports, read live above.
      includeOpsAlerts: canReadShopMoney,
      evidence,
      diversPerDivemaster: shopCrewTarget(shop),
      roles,
      withForecast: true,
      // The reader, for the unfiled incident reports row.
      viewerPersonId: personId,
    }),
    getShopDayDepartures(db, shop.id, shop.timezone, tomorrowNoon(now, shop.timezone), evidence),
    closingStations.length > 0
      ? listHeadCountCloses(
          db,
          shop.id,
          closingStations
            .filter((station) => station.status === "all_home")
            .map(({ tripId, crewAccountedFor }) => ({ tripId, crewClosed: crewAccountedFor })),
        )
      : new Map<string, { closedAt: Date; closedBy: string }>(),
    eveningClose.allHome ? shopHasSailedBefore(db, shop.id, dayBounds.from) : true,
    readDayMoney(db, shop, dayBounds, {
      personId: personId,
      withTakings: eveningClose.closing && canReadShopMoney,
    }),
  ]);
  return { work, tomorrowDepartures, headCountCloses, sailedBefore, dayMoney };
}

/** The shop home in one call: the first wave, then the second. `firstRun` is null once every setup step is done or hidden (desk-ops-01); never asked for a demo shop. */
export async function getShopHome(
  db: AppDb,
  shop: HomeShop,
  input: {
    shopSlug: string;
    personId: string;
    roles: readonly Role[];
    now: Date;
    arrivalQuery: string;
    orientationRole: string | null;
    t: StaffTranslator;
    locale: string;
  },
) {
  const { now, personId } = input;
  const season = { month: shop.seasonStartMonth, day: shop.seasonStartDay };
  const first = await readTodayFirstWave({
    db,
    shop,
    personId,
    now,
    arrivalQuery: input.arrivalQuery,
    orientationRole: input.orientationRole,
    season,
  });
  // The lens (20260721-role-aware-landing).
  const lens = roleLensFor(input.roles);
  const eveningClose = assembleTodayEveningClose(first.closeout, now);
  const dayBounds = shopDayBounds(now, shop.timezone);
  const second = await readTodaySecondWave({
    db,
    shop,
    shopSlug: input.shopSlug,
    personId,
    roles: input.roles,
    now,
    lens,
    t: input.t,
    locale: input.locale,
    canReadShopMoney: first.canReadShopMoney,
    evidence: first.evidence,
    eveningClose,
    dayBounds,
  });
  const firstRun = first.firstRunReads
    ? firstRunFrom(first.firstRunReads, shop, first.stripeAccount)
    : null;
  // The checklist asks for the units itself; the queue row would ask twice.
  const work = firstRun
    ? {
        ...second.work,
        actions: second.work.actions.filter((action) => action.kind !== "units_unconfirmed"),
      }
    : second.work;
  return { ...first, ...second, work, season, lens, eveningClose, dayBounds, firstRun };
}
