import Link from "next/link";
import { connection } from "next/server";
import type { ComponentProps } from "react";
import { bindFormDraft, draftForForm } from "@/app/actions/form-draft-props";
import { EmptyState } from "@/components/EmptyState";
import { buttonClass } from "@/components/ui/button";
import { getScheduleBoardPage } from "@/features/trips/schedule-board-page";
import { requestTranslator } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { DiverLocale } from "@/i18n/settings";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { resolveWeekStart } from "@/lib/crew-and-boats/week-board";
import { toShopCurrency } from "@/lib/money/money";
import { uuidParam } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { toDateInputValue, utcToWallTime } from "@/lib/time/zoned";
import { serviceWindowFrom } from "@/lib/trips/service-window";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { resolveRescheduleNoticeSnapshot } from "../../_components/RescheduleNotice";
import { ScheduleViews } from "../_components/ScheduleViews";
import { BoardPageShell } from "./_components/BoardPageShell";
import type { BoardSearchParams } from "./_components/board-search-params";
import { boardWeekView } from "./_components/board-week-view";
import { builderInitialCourse } from "./_components/builder-course-options";
import { builderReader, priceInputWithDefaults } from "./_components/builder-inputs";
import { builderRequestPlan } from "./_components/builder-request-plan";
import { ScheduleBoardNoticeView } from "./_components/ScheduleBoardNoticeView";
import { ScheduleBuilder } from "./_components/ScheduleBuilder";
import {
  addDepartureAction,
  duplicateDepartureAction,
  moveDepartureAction,
  removeDepartureAction,
} from "./actions";
import { builderNoticeFor, verifiedGearMoveNotice } from "./builder-notices";
import {
  loadBuilderOptionsAction,
  loadMovePreflightAction,
  loadTideWindowAction,
  loadWeekdayPatternAction,
} from "./loader-actions";

type BoardPageRead = Awaited<ReturnType<typeof getScheduleBoardPage>>;

const RESCHEDULE_WORDS = ["shared.rescheduleHold", "shared.sendHold.undo"] as const;

const BUILDER_WORDS = [
  "schedule.builder",
  "schedule.week.asked",
  "schedule.week.next",
  "schedule.week.noBoats",
  "schedule.week.previous",
  "schedule.week.quietDays",
  "schedule.week.thisWeek",
  "schedule.notices.alreadySailed",
  "schedule.notices.notScheduled",
  "shared.tripDiveFields",
  "shared.forgiving.typedAs",
  "shared.formDraft.pickedUp",
  "shared.formDraft.startOver",
  "boats.boatSelectLabel",
  "boats.diveModeLabel",
  "boats.modeBoat",
  "boats.modePool",
  "boats.modeShore",
  "boats.requestPlanBoatExceeded",
  "boats.requestPlanBoatRecommendation",
  "boats.requestPlanCrewSuggestion",
  "boats.unassignedBoat",
  "lenses.tripFieldLabel",
  "lenses.tripFieldNone",
  "requests.addDeparture",
  "trips.rehearsal.label",
  "words.busy.adding",
  "words.dismiss.neverMind",
] as const;

function requestIdsOf(requests: string | undefined): string[] {
  return [
    ...new Set(
      (requests ?? "")
        .split(",")
        .map((value) => uuidParam(value))
        .filter((value): value is string => Boolean(value)),
    ),
  ];
}

function yardWindowsOf(shopBoats: BoardPageRead["shopBoats"]) {
  return new Map(
    shopBoats.flatMap((boat) => {
      const window = serviceWindowFrom(
        boat.outOfServiceFrom,
        boat.outOfServiceUntil,
        boat.outOfServiceReason,
      );
      return window ? [[boat.id, window] as const] : [];
    }),
  );
}

async function boardNoticesOf(
  { builder, count, created, held, tell, series, on, result }: BoardSearchParams,
  shopId: string,
  locale: DiverLocale,
  st: StaffTranslator,
): Promise<ComponentProps<typeof ScheduleBoardNoticeView>> {
  const gearNotice = builder === "moved" ? verifiedGearMoveNotice(result, shopId, st) : null;
  return {
    notice: builderNoticeFor({ builder, count, created, series, on, locale, st }),
    initialNotice:
      builder === "moved" || (held !== undefined && tell !== undefined)
        ? await resolveRescheduleNoticeSnapshot({ shopId, heldId: held, tell })
        : null,
    gearMessage: gearNotice?.message,
    resultId: gearNotice?.id,
    resultKey:
      result ??
      (builder ? [builder, count, created, series, on].filter(Boolean).join(":") : undefined),
  };
}

function AddDepartureLink({
  shopSlug,
  returnWeek,
  st,
}: {
  shopSlug: string;
  returnWeek: string | undefined;
  st: StaffTranslator;
}) {
  return (
    <Link
      href={`/shop/${shopSlug}/schedule/board?add=1${returnWeek ? `&week=${returnWeek}` : ""}`}
      scroll={false}
      className={buttonClass()}
    >
      {st("schedule.scheduleTrip")}
    </Link>
  );
}

/** The staff operations board — KPI tiles and the add/move/copy/remove departure builder. */
export async function ScheduleBoardPageBody({
  surface: { session, db, shop },
  params: { shopSlug },
  searchParams: query,
}: StaffPageBodyProps<{ shopSlug: string }, BoardSearchParams>) {
  await connection(); // schedule is live data — render per request, not at build
  const { add, date, course, requests, site, week } = query;
  const carryFrom = uuidParam(query.carryFrom);
  const draftBinding = bindFormDraft(session.user);

  const tz = shop.timezone;
  // Some of this staff page's copy (the header eyebrow/title/description,
  // the empty-board line) has always lived in the diver bundle rather than
  // the staff one — pre-existing, unrelated to this split, left as-is.
  const { locale, t } = await requestTranslator(shop.defaultLocale);
  const st = staffTranslator(locale);
  const now = nowDate();
  const todayIso = toDateInputValue(utcToWallTime(now, tz));

  // Which week the desktop grid draws.
  const weekStartIso = resolveWeekStart(week, todayIso);
  const returnWeek = week ? weekStartIso : undefined;

  // The upcoming stream, the week grid and what it is read beside, the fleet, the week's date
  // requests, and the add panel's draft and requested course, site and requests, in one wave
  // (`getScheduleBoardPage`). Builder catalog options load lazily when the add panel opens.
  const {
    draft,
    range,
    canConfigure,
    openRollCalls,
    shopBoats,
    weekRows,
    weekAsks,
    boatsEverOwned,
    weekAround,
    requestedCourse,
    requestedSite,
    requestRows,
    weekConflicts,
  } = await getScheduleBoardPage(db, shop, session.user.personId, {
    weekStartIso,
    now,
    course,
    site,
    requestIds: requestIdsOf(requests),
  });
  const addDraft = draftForForm(draft, locale, shop.timezone);
  const boatMap = new Map(boatsEverOwned.map((boat) => [boat.id, boat.name]));
  const hasUpcoming = range.first !== null;
  const requestPlan = builderRequestPlan({ requestRows, shop, shopBoats, st, locale });

  const notices = await boardNoticesOf(query, shop.id, locale, st);

  // `?course=` always implies an open panel: it would otherwise land on a board
  // that silently swallowed the course the link named.
  const addPanelState =
    add === "full" ? "expanded" : add || requestedCourse || requestedSite ? "quick" : "closed";

  // The date an add panel opens on when the URL names none.
  const firstUpcomingDateIso = range.first
    ? toDateInputValue(utcToWallTime(range.first, tz))
    : null;
  const currency = toShopCurrency(shop.currency);
  const builderWeek = boardWeekView({
    shopSlug,
    weekStartIso,
    todayIso,
    range,
    weekRows,
    weekAsks,
    openRollCalls,
    weekConflicts,
    ...weekAround,
    boatMap,
    // The board warns about a departure on a hull in the yard.
    yardWindows: yardWindowsOf(shopBoats),
    shop,
    boatCount: shopBoats.length,
    hasUpcoming,
    currency,
    locale,
    tz,
    st,
  });

  return (
    <BoardPageShell
      hasUpcoming={hasUpcoming}
      canConfigure={canConfigure}
      shopSlug={shopSlug}
      returnWeek={returnWeek}
      st={st}
    >
      <ScheduleViews
        shopSlug={shopSlug}
        crewSchedule={shop.crewScheduleEnabled}
        current="week"
        week={weekStartIso}
        t={st}
      />

      <StaffIntlProvider locale={locale} timeZone={tz} namespaces={RESCHEDULE_WORDS}>
        <ScheduleBoardNoticeView {...notices} />
      </StaffIntlProvider>

      {!hasUpcoming ? (
        <EmptyState
          title={t("schedule.noUpcomingStaff")}
          body={t("schedule.noTripsStaff")}
          // Gated on the same live check the header's add link uses.
          action={canConfigure ? <AddDepartureLink {...{ shopSlug, returnWeek, st }} /> : undefined}
        />
      ) : null}

      <StaffIntlProvider locale={locale} timeZone={tz} namespaces={BUILDER_WORDS}>
        <ScheduleBuilder
          key={draftBinding.scope}
          context={{
            shopSlug,
            ...builderReader(locale, tz),
            addDraft,
            loadPattern: loadWeekdayPatternAction,
            loadTideWindow: loadTideWindowAction,
            loadOptions: loadBuilderOptionsAction,
            initialOptions:
              addPanelState !== "closed" && canConfigure ? await loadBuilderOptionsAction() : null,
            loadMovePreflight: loadMovePreflightAction,
            price: priceInputWithDefaults(currency, shop.tripDefaults, locale),
            // Only a real `YYYY-MM-DD` from `?date=` is honoured; anything else
            // falls back to the soonest day already on the board.
            defaultDateIso:
              date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : (firstUpcomingDateIso ?? todayIso),
            canConfigure,
            initialCourse: requestedCourse
              ? builderInitialCourse(requestedCourse, shop, locale, st)
              : null,
            initialSite: requestedSite && { id: requestedSite.id, name: requestedSite.name },
            requestPlan,
            carryFrom,
            openAdd: addPanelState,
            returnWeek,
            week: builderWeek,
            actions: {
              add: addDepartureAction,
              move: moveDepartureAction,
              duplicate: duplicateDepartureAction,
              remove: removeDepartureAction,
              draft: draftBinding.actions,
            },
          }}
        />
      </StaffIntlProvider>
    </BoardPageShell>
  );
}
