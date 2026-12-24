import { urgencyFor } from "@/features/day/today-urgency";
import { boatSafetyNoticeText } from "@/i18n/boat-safety-labels";
import { gearServiceKindLabel } from "@/i18n/gear-labels";
import {
  gearDueBackDetailText,
  gearDueBackSubjectText,
  gearNeverPickedUpDetailText,
  gearOverdueDetailText,
  gearOverdueGroupText,
  gearServiceDueDetailText,
  openBoatCheckActionText,
  openBoatsActionText,
  openGearUnitActionText,
  openRentalsActionText,
  openWorkOrderActionText,
  rentalFitConfirmDetailText,
  workOrderLateDetailText,
  workOrderUncollectedDetailText,
} from "@/i18n/today-gear-labels";
import {
  openDiverActionText,
  openStaffingActionText,
  staffCredentialDueDetailText,
} from "@/i18n/today-labels";
import {
  calendarDateToUtcMidnight,
  formatCalendarDate,
  isCalendarDateExpired,
  isValidCalendarDate,
} from "@/lib/time/calendar-date";
import { HOUR_MS } from "@/lib/time/clock";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { wallTimeToUtc } from "@/lib/time/zoned";
import type { TodayAction } from "./today";
import type { TodayRowsContext } from "./today-rows-context";
import { at } from "./today-shared";

// A calendar date's instant on the shop's own clock: midnight opening or closing the day.
function localMidnight(day: string, timeZone: string, plusDays = 0): Date {
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  return wallTimeToUtc(
    { year: year ?? 0, month: month ?? 1, day: (dayOfMonth ?? 1) + plusDays, hour: 0, minute: 0 },
    timeZone,
  );
}

// A calendar date's instant on the shop's own clock: midnight opening or closing the day.
function pushOverdueGearRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, timeZone, locale, t } = ctx;
  const { overdueGear } = ctx.wave;
  // Several people share one count leading to Rentals; for one person the
  // detail still names each unit and distinguishes the two kinds of chase.
  const overduePeople = groupByPerson(overdueGear);
  if (overduePeople.length > 1 && overdueGear[0]) {
    const words = gearOverdueGroupText(t, overdueGear.length, overduePeople.length);
    actions.push({
      id: "gear-overdue",
      kind: "gear_overdue",
      urgency: "now",
      subject: words.subject,
      context: null,
      detail: words.detail,
      actionLabel: openRentalsActionText(t),
      href: `/shop/${shopSlug}/gear?view=rentals`,
      dueAt: localMidnight(overdueGear[0].reservedUntil, timeZone, 1),
    });
  }
  for (const rows of overduePeople.length === 1 ? overduePeople : []) {
    const first = rows[0];
    if (!first) continue;
    // A checked-out unit is a phone call; a never-collected one wants its claim released. Each day and chase keeps its own sentence.
    const sentences = new Map<string, { out: boolean; dueOn: string; unitLabels: string[] }>();
    for (const row of rows) {
      const out = row.checkedOutAt !== null;
      const key = `${out}:${row.reservedUntil}`;
      const sentence = sentences.get(key) ?? { out, dueOn: row.reservedUntil, unitLabels: [] };
      sentence.unitLabels.push(row.label);
      sentences.set(key, sentence);
    }
    actions.push({
      id: `gear-overdue:${first.personId}`,
      kind: "gear_overdue",
      // The window already closed, so there is no future instant to derive urgency from.
      urgency: "now",
      subject: first.personName,
      context: tripTitlesContext(rows, locale),
      detail: [...sentences.values()]
        .map(({ out, dueOn, unitLabels }) =>
          (out ? gearOverdueDetailText : gearNeverPickedUpDetailText)(t, locale, {
            unitLabels,
            dueOn: formatCalendarDate(dueOn, locale),
          }),
        )
        .join(" "),
      actionLabel: openRentalsActionText(t),
      href: `/shop/${shopSlug}/gear?view=rentals`,
      // The reader orders by `reservedUntil`, so the first row is the longest out.
      dueAt: localMidnight(first.reservedUntil, timeZone, 1),
    });
  }
}

function pushGearDueRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, timeZone, locale, t, now } = ctx;
  const { dueBackGear, gearServiceDueRows } = ctx.wave;
  // Returns due today share one row; overdue gear keeps a row per person when there is only one.
  const dueBackPeople = groupByPerson(dueBackGear).flatMap((rows) => rows.slice(0, 1));
  const [firstDueBack] = dueBackPeople;
  if (firstDueBack) {
    const dueAt = localMidnight(firstDueBack.reservedUntil, timeZone, 1);
    actions.push({
      id: "gear-due-back",
      kind: "gear_due_back",
      urgency: urgencyFor(dueAt, now),
      subject: gearDueBackSubjectText(
        t,
        locale,
        dueBackPeople.map((row) => row.personName),
      ),
      context: null,
      detail: gearDueBackDetailText(t),
      actionLabel: openRentalsActionText(t),
      href: `/shop/${shopSlug}/gear?view=rentals`,
      dueAt,
    });
  }
  for (const row of gearServiceDueRows) {
    if (row.state.state !== "overdue" && row.state.state !== "due_soon") continue;
    const dueAt = localMidnight(row.state.nextDueOn, timeZone);
    actions.push({
      id: `gear-service:${row.gearItemId}`,
      kind: "gear_service_due",
      // Counter work today, never "imminent": that band means boats and people.
      urgency: row.state.state === "overdue" ? "now" : urgencyFor(dueAt, now),
      subject: row.label,
      context: null,
      detail: gearServiceDueDetailText(t, {
        clockLabel: gearServiceKindLabel(t, row.state.kind),
        overdue: row.state.state === "overdue",
        dueOn: formatCalendarDate(row.state.nextDueOn, locale),
      }),
      actionLabel: openGearUnitActionText(t),
      href: `/shop/${shopSlug}/gear/${row.gearItemId}`,
      dueAt,
    });
  }
}

function pushBoatSafetyRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { todayTrips, shopSlug, timeZone, locale, t, now } = ctx;
  const { boatSafety } = ctx.wave;
  // The boat and its emergency kit, two kinds of row from one read:
  // - On each departure sailing today, missing or expiring O2, AED or flares: danger, every role, at its Boat tab. Gates nothing.
  // - The owner's errands: papers inside their window, and kit run out ashore or on a boat not sailing today.
  // The sentences are the pre-departure check's own.
  const todayTripsById = new Map(todayTrips.map((trip) => [trip.id, trip]));
  for (const row of boatSafety.departures) {
    const trip = todayTripsById.get(row.tripId);
    if (!trip) continue;
    const when = at(trip.startsAt, timeZone, locale);
    actions.push({
      id: `boat-safety-kit:${row.tripId}`,
      kind: "boat_safety_kit",
      urgency: urgencyFor(trip.startsAt, now),
      subject: row.boatName,
      context: when,
      departure: { tripId: trip.id, label: `${trip.title} · ${when}` },
      detail: row.notices.map((notice) => boatSafetyNoticeText(t, locale, notice)).join(" · "),
      actionLabel: openBoatCheckActionText(t),
      href: `/shop/${shopSlug}/trips/${trip.id}/manifest`,
      dueAt: trip.startsAt,
    });
  }
  for (const row of boatSafety.errands) {
    const detail = row.notices.map((notice) => boatSafetyNoticeText(t, locale, notice)).join(" · ");
    actions.push(
      row.subject === "boat"
        ? {
            id: `boat-safety:boat:${row.boatId}`,
            // Loud, and still nothing refuses a departure (H-20261015-lapsed-boat-papers-loud).
            kind: row.expired ? "boat_papers_lapsed" : "boat_papers_due",
            urgency: row.expired ? "now" : "later",
            subject: row.name,
            context: null,
            detail,
            actionLabel: openBoatsActionText(t),
            href: `/shop/${shopSlug}/boats`,
            dueAt: null,
          }
        : {
            id: `boat-safety:kit:${row.gearItemId}`,
            kind: "boat_safety_expired",
            urgency: "now",
            subject: row.label,
            context: null,
            detail,
            actionLabel: openGearUnitActionText(t),
            href: `/shop/${shopSlug}/gear/${row.gearItemId}`,
            dueAt: null,
          },
    );
  }
}

function pushBenchRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, timeZone, locale, t } = ctx;
  const { workOrdersNeedingAttention } = ctx.wave;
  // The bench (ADR 20261008-work-order-follow-up): counter promises, not the register's service clocks, so one unit can carry both.
  for (const row of workOrdersNeedingAttention) {
    const late = row.reason === "past_promise";
    actions.push({
      id: `work-order-${late ? "late" : "uncollected"}:${row.workOrderId}`,
      kind: late ? "work_order_late" : "work_order_uncollected",
      // Both dates are behind the shop: never "imminent".
      urgency: late ? "now" : "later",
      subject: row.subject,
      context: null,
      detail: late
        ? workOrderLateDetailText(t, { promisedOn: formatCalendarDate(row.since, locale) })
        : workOrderUncollectedDetailText(t, { readyOn: formatCalendarDate(row.since, locale) }),
      actionLabel: openWorkOrderActionText(t),
      href:
        row.benchClosed && row.fleetUnitId
          ? `/shop/${shopSlug}/gear/${row.fleetUnitId}`
          : `/shop/${shopSlug}/gear/work-orders/${row.workOrderId}`,
      dueAt: localMidnight(row.since, timeZone, late ? 1 : 0),
    });
  }
}

function pushFitAdjustedRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, t } = ctx;
  const { fitAdjustedReturns } = ctx.wave;
  // A question, not a problem: the swap was confirmed at the counter; this asks once whether to keep it.
  for (const row of fitAdjustedReturns) {
    actions.push({
      id: `rental-fit:${row.reservationId}`,
      kind: "rental_fit_confirm",
      urgency: "later",
      subject: row.personName,
      context: row.tripTitle,
      detail: rentalFitConfirmDetailText(t, {
        personName: row.personName,
        unitLabel: row.unitLabel,
        size: row.size,
      }),
      actionLabel: openDiverActionText(t),
      href: `/shop/${shopSlug}/divers/${row.personId}`,
      rentalFit: { reservationId: row.reservationId },
      dueAt: row.tripEndsAt,
    });
  }
}

function pushStaffCredentialRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { todayLocal, shopSlug, locale, t, now } = ctx;
  const { credentialRows } = ctx.wave;
  const credentialHorizon = now.getTime() + 30 * 24 * HOUR_MS;
  // One row per staffer; each credential keeps its own sentence and date.
  const credentialsByPerson = new Map<
    string,
    { name: string; dueAt: Date; overdue: boolean; sentences: string[] }
  >();
  for (const row of credentialRows) {
    const renewsAt = row.credential.renewsAt;
    if (!renewsAt || !isValidCalendarDate(renewsAt)) continue;
    const dueAt = calendarDateToUtcMidnight(renewsAt);
    if (dueAt.getTime() > credentialHorizon) continue;
    // A date-only expiry is good through the end of its own local day; UTC midnight read it overdue the evening before west of Greenwich.
    const overdue = isCalendarDateExpired(renewsAt, todayLocal);
    const sentence = staffCredentialDueDetailText(t, {
      credential: row.credential.name,
      dueOn: formatCalendarDate(renewsAt, locale),
      overdue,
    });
    const entry = credentialsByPerson.get(row.person.id);
    if (!entry) {
      credentialsByPerson.set(row.person.id, {
        name: row.person.fullName,
        dueAt,
        overdue,
        sentences: [sentence],
      });
      continue;
    }
    entry.sentences.push(sentence);
    entry.overdue ||= overdue;
    if (dueAt < entry.dueAt) entry.dueAt = dueAt;
  }
  for (const [personId, entry] of credentialsByPerson) {
    actions.push({
      id: `staff-credential:${personId}`,
      kind: "staff_credential_due",
      staffPersonId: personId,
      urgency: entry.overdue ? "now" : urgencyFor(entry.dueAt, now),
      subject: entry.name,
      context: null,
      detail: entry.sentences.join(" "),
      actionLabel: openStaffingActionText(t),
      href: `/shop/${shopSlug}/settings/team#credentials`,
      dueAt: entry.dueAt,
    });
  }
}

export function pushEquipmentRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  pushOverdueGearRows(actions, ctx);
  pushGearDueRows(actions, ctx);
  pushBoatSafetyRows(actions, ctx);
  pushBenchRows(actions, ctx);
  pushFitAdjustedRows(actions, ctx);
  pushStaffCredentialRows(actions, ctx);
}

function groupByPerson<T extends { personId: string }>(rows: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.personId);
    if (group) group.push(row);
    else groups.set(row.personId, [row]);
  }
  return [...groups.values()];
}

function tripTitlesContext(
  rows: readonly { tripTitle: string | null }[],
  locale: string,
): string | null {
  const titles = [...new Set(rows.flatMap((row) => (row.tripTitle ? [row.tripTitle] : [])))];
  return titles.length > 0
    ? cachedListFormat(locale, { type: "conjunction" }).format(titles)
    : null;
}
