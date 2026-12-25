import { canAcceptPayments, factOfScaleFor, type getShopHome } from "@/features/day/today";
import { publicAppUrl } from "@/lib/messages/notifications";
import { publicSchedulePath } from "@/lib/public-site/public-routes";

export type ShopHomeReading = Awaited<ReturnType<typeof getShopHome>>;

/** Which once-in-a-while cards and rows Today shows this reader, and which wait for another. */
export function todayMoments({
  home,
  shop,
  shopSlug,
  created,
  seriesCount,
  hasOrientation,
}: {
  home: ShopHomeReading;
  shop: { isDemo: boolean };
  shopSlug: string;
  created: string | undefined;
  seriesCount: number;
  /** This reader's role has a tour to show. */
  hasOrientation: boolean;
}) {
  const {
    shopTripCount,
    stripeAccount,
    everTakenAnOrder,
    firstBookingRead,
    scale,
    orientationDismissed,
    season,
    firstRun,
  } = home;
  // **The setup checklist stands until every step is done or the owner hides it** (desk-ops-01): a
  // shop that typed a boat at sign-up has a departure on its first morning and everything else
  // still to do.
  const showFirstRunChecklist = firstRun !== null;
  // **The first morning proper**: the checklist and no departure at all, so there is no day to
  // summarize, no first booking and no fact of scale, and the header says the shop is live.
  const firstMorning = showFirstRunChecklist && shopTripCount === 0;
  // The desk group's one presence-derived row (ADR 20260827-first-light, decision 6): the shop has
  // departures, cannot take money online, and has never taken an order at all.
  const paymentsRowCandidate = !shop.isDemo && !showFirstRunChecklist;
  const [paymentsAccount, hasEverTakenAnOrder] = paymentsRowCandidate
    ? [stripeAccount, everTakenAnOrder]
    : [null, true];
  const showPaymentsRow =
    paymentsRowCandidate && !canAcceptPayments(paymentsAccount) && !hasEverTakenAnOrder;
  // **The shop's first booking, while it is still the only one** (ADR 20260827-first-light,
  // decision 6). Skipped in first run (no departures, no bookings) and on a seeded demo board.
  const firstBooking = firstMorning ? null : firstBookingRead;
  // **One fact of scale, on the day it is true** (ADR 20260904-reef-all-the-way-down, decision 2,
  // Budget rule 3).
  const factOfScale = firstMorning ? null : factOfScaleFor({ seasonStart: season, ...scale });
  // The first departure ever landing on the board is the moment this shop became bookable — and the
  // moment the setup ledger above leaves the page.
  const firstBookableMoment =
    Boolean(created) && !shop.isDemo && shopTripCount === Math.max(seriesCount, 1);
  // **One orientation moment at a time.** The shop's first-bookable card and the role orientation
  // are both "you are new here, look at this", so the orientation waits while the card shows.
  const showOrientation =
    hasOrientation &&
    !showFirstRunChecklist &&
    !(Boolean(created) && firstBookableMoment) &&
    !orientationDismissed;
  const shareOrigin = showFirstRunChecklist || firstBookableMoment ? publicAppUrl() : null;
  const publicScheduleUrl = shareOrigin
    ? new URL(publicSchedulePath(shopSlug), `${shareOrigin}/`).toString()
    : publicSchedulePath(shopSlug);
  return {
    showFirstRunChecklist,
    firstMorning,
    showPaymentsRow,
    firstBooking,
    factOfScale,
    firstBookableMoment,
    showOrientation,
    publicScheduleUrl,
  };
}
