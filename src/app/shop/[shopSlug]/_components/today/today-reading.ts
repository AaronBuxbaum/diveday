import type { ShopSurface } from "@/features/accounts/session";
import {
  assembleDaySpine,
  daySummaryBlocked,
  getShopHome,
  readNeedsYou,
  spineIsQuiet,
} from "@/features/day/today";
import { orientationRoleFor } from "@/i18n/orientation-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { daySpineSummaryText } from "@/i18n/today-labels";
import { FORM_DRAFT_RESUME_SUFFIX } from "@/lib/platform/form-drafts";
import { formatTime } from "@/lib/time/format";
import type { EveningReading, SpineDraft } from "./DaySpine";
import { todayMoments } from "./today-moments";
import { hasTodayWorkToShow } from "./today-work-to-show";

export type TodayReading = Awaited<ReturnType<typeof readToday>>;

/** Everything Today draws, read and worked out once, before any of it is on the page. */
export async function readToday({
  session,
  db,
  shop,
  shopSlug,
  created,
  seriesCount,
  arrivalQuery,
  now,
  locale,
  t,
}: {
  session: ShopSurface["session"];
  db: ShopSurface["db"];
  shop: ShopSurface["shop"];
  shopSlug: string;
  created: string | undefined;
  seriesCount: number;
  arrivalQuery: string;
  now: Date;
  locale: string;
  t: StaffTranslator;
}) {
  // Real shops only — the demo shop already teaches its own tour via the role switcher banner, and
  // a dismissal there would be meaningless (every demo visit signs in as a fresh, credential-shared
  // session).
  const orientationRole = shop.isDemo ? null : orientationRoleFor(session.user.roles);
  // **Three waves, one call** (`getShopHome`): the first needs only the shop, the reader and the
  // clock; the second (the queue, tomorrow's cards, the closing reads and the day's money) needs
  // its answers; the third is the reads only a first-run shop makes.
  const home = await getShopHome(db, shop, {
    shopSlug,
    personId: session.user.personId,
    roles: session.user.roles,
    now,
    arrivalQuery,
    orientationRole,
    t,
    locale,
  });
  const { evidence, closeout, lens, eveningClose, work, dayMoney } = home;
  const moments = todayMoments({
    home,
    shop,
    shopSlug,
    created,
    seriesCount,
    hasOrientation: orientationRole !== null,
  });
  const spineDrafts: SpineDraft[] = home.freshDrafts.map((draft) => ({
    form: draft.form,
    // Exhaustive by type rather than a ternary: a fourth draft kind added without a door here used
    // to resolve, silently, to the diver form — a "resume" link that opened the wrong page with
    // somebody else's answers in it.
    href: `/shop/${shopSlug}${FORM_DRAFT_RESUME_SUFFIX[draft.form]}`,
  }));
  const { crewedTripIds, crewedSessions } = work;
  const spine = assembleDaySpine(work, { departures: home.tomorrowDepartures, actions: [] });
  // The day's whole board, in clock order; the strip's marks and the count under the date read it.
  const dayDepartures = [...closeout.departures].sort(
    (a, b) => a.startsAt.getTime() - b.startsAt.getTime(),
  );
  // **One reading of Needs you for every role**: the sentence under the date counts the rows of the
  // reader's own list about the boat it names, and the spine is handed the same reading for its
  // count and its all-clear line.
  const blockedFigures = daySummaryBlocked(evidence, shop.timezone, now, work.blockedAboard);
  const needsYou = readNeedsYou(spine, {
    crewedTripIds: lens === "boat" ? crewedTripIds : [],
    readerPersonId: session.user.personId,
    drafts: spineDrafts.length,
    paymentsRow: moments.showPaymentsRow,
    blocked: blockedFigures.blocked,
    now,
  });
  const daySummaryText = moments.firstMorning
    ? null
    : daySpineSummaryText(t, {
        // The day's boats, not the queue's: a day whose work is all done still has three boats on
        // it, and the line under the date says what the day *is* before it says what is left of it.
        boats: dayDepartures.length,
        ...blockedFigures,
        jobs: needsYou.dueBeforeNext,
        nextDepartureTime: needsYou.next
          ? formatTime(needsYou.next.startsAt, locale, shop.timezone)
          : null,
      });
  // The whole page is empty at once, and collapses to a heading, one sentence
  // and the one act available — never a spine of empty groups. Every clause of
  // that rule lives with the spine (`spineIsQuiet`), first-run included: the
  // setup ledger and the quiet-day collapse are exclusive compositions, and
  // saying so there rather than in an `&&` here is what keeps a later caller
  // from composing them by forgetting.
  const quietDay = spineIsQuiet(
    spine,
    moments.showPaymentsRow,
    eveningClose.stations.length + (eveningClose.carryover ? 1 : 0),
    moments.showFirstRunChecklist,
  );

  const evening: Omit<EveningReading, "recapEditors"> = {
    close: eveningClose,
    takings: dayMoney.takings,
    headCountCloses: home.headCountCloses,
    firstEver: eveningClose.allHome && !home.sailedBefore,
  };
  // The page's one idea is the work (ADR 20260720-today-work-queue), so instructional content sizes
  // itself against whether any exists: a station, a queue row, or — under the instructor lens — a
  // session block means orientation shrinks to a line rather than pushing that work below the fold.
  const hasWorkToShow = hasTodayWorkToShow(spine, eveningClose, lens, crewedSessions.length > 0);

  return {
    home,
    moments,
    orientationRole,
    spine,
    spineDrafts,
    needsYou,
    daySummaryText,
    boatsToday: dayDepartures.length > 0,
    quietDay,
    evening,
    hasWorkToShow,
  };
}
