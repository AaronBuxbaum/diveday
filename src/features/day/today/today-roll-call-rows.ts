import type { BoatClash, CrewClash } from "@/db/trips/trips";
import { urgencyFor } from "@/features/day/today-urgency";
import {
  boatClashDetailText,
  crewClashDetailText,
  crewClashSailedDetailText,
  openCrewActionText,
  openRollCallActionText,
  openTripActionText,
  rollCallAlertedText,
  rollCallGapDetailText,
} from "@/i18n/today-labels";
import { ROLL_CALL_GAPS } from "@/lib/boarding/roll-call-gaps";
import { formatDateTimeTz } from "@/lib/time/format";
import { departureClockOrder } from "./day-spine";
import { blockedDiverActions, crewClashPhase, rollCallGapUrgency, type TodayAction } from "./today";
import type { TodayRowsContext } from "./today-rows-context";
import { at } from "./today-shared";

type ClockTrip = { id: string; title: string; startsAt: Date; boatId: string | null };

function pushBlockedAboardRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, timeZone, locale, t, now } = ctx;
  const { boatsOut } = ctx.wave;
  // Only the boarded ones: an ashore blocker on a boat that has gone is noise.
  for (const trip of boatsOut.out) {
    const label = `${trip.title} · ${at(trip.startsAt, timeZone, locale)}`;
    const aboard = boatsOut.blocked
      .filter((row) => row.booking.tripId === trip.id)
      .map((row) => ({
        bookingId: row.booking.id,
        personId: row.person.id,
        fullName: row.person.fullName,
        tripId: trip.id,
        tripTitle: label,
        startsAt: trip.startsAt,
        blockers: row.readiness.blockers,
        aboard: true,
      }));
    // Money alone changes nothing in the water, so it keeps no row here.
    actions.push(
      ...blockedDiverActions(aboard, shopSlug, now, t).filter(
        (action) => action.kind === "blocked_aboard",
      ),
    );
  }
}

function pushOpenCountRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, timeZone, locale, t } = ctx;
  const { rollCallGaps } = ctx.wave;
  // Somebody on a boat's list is not accounted for (DOM-H3). After-dive rows are the only ones that can mean a diver is in the water, so they lead: top severity, pinned urgency, dated at tie-up.
  // Dock-count rows ride the same path with their own kind and words; one string for both would cry "in the water" on most trips.
  for (const gap of rollCallGaps) {
    const checkpoint = gap.diveNumber >= 1 ? `after_dive_${gap.diveNumber}` : "departure";
    // A course raises one row per meeting day; a one-day trip's id is unchanged.
    const day = (gap.dayNumber ?? 1) > 1 ? `:day${gap.dayNumber}` : "";
    actions.push({
      id: `roll-call:${gap.tripId}:${gap.reason}:${checkpoint}${day}`,
      kind: ROLL_CALL_GAPS[gap.reason].todayKind,
      urgency: rollCallGapUrgency(gap.reason, gap.stale),
      subject: gap.title,
      // Timezone spelled out: a bare time would read as this morning for a boat back last night.
      context: formatDateTimeTz(gap.endsAt, locale, timeZone),
      // Its own header: the return is a different moment than the departure.
      departure: {
        tripId: gap.tripId,
        label: `${gap.title} · ${formatDateTimeTz(gap.endsAt, locale, timeZone)}`,
      },
      aboutDeparture: true,
      // Who has been alerted, and when (H-20261014-stale-roll-call-recipients).
      detail: [
        gap.dayNumber === undefined
          ? rollCallGapDetailText(t, gap)
          : t("today.detail.rollCallMeetingDay", {
              day: gap.dayNumber,
              date: formatDateTimeTz(gap.endsAt, locale, timeZone),
              detail: rollCallGapDetailText(t, gap),
            }),
        rollCallAlertedText(t, gap, locale, timeZone),
      ]
        .filter(Boolean)
        .join(" "),
      meetingDayNumber: gap.dayNumber,
      detailWithoutMeetingDay:
        (gap.dayNumber ?? 1) > 1
          ? undefined
          : [rollCallGapDetailText(t, gap), rollCallAlertedText(t, gap, locale, timeZone)]
              .filter(Boolean)
              .join(" "),
      actionLabel: openRollCallActionText(t),
      // Straight to the open checkpoint, one tap from the count that closes it.
      href: `/shop/${shopSlug}/trips/${gap.tripId}/manifest?checkpoint=${checkpoint}`,
      dueAt: gap.endsAt,
    });
  }
}

type ClashLeg = { clash: CrewClash; startsAt: Date };
type SailedLeg = { clash: CrewClash; endsAt: Date };
function crewClashStandings(ctx: TodayRowsContext) {
  const { now } = ctx;
  const { crewClashState } = ctx.wave;
  const standings = new Map<string, { ahead: ClashLeg[]; out: SailedLeg[] }>();
  for (const trip of crewClashState.departures) {
    const clashes = crewClashState.clashes.get(trip.id) ?? [];
    if (clashes.length === 0) continue;
    const crewAnswered = crewClashState.crew.get(trip.id) ?? new Map<string, string>();
    const recorded =
      [...(crewClashState.divers.get(trip.id)?.values() ?? [])].some(
        (state) => state === "boarded",
      ) || [...crewAnswered.values()].some((state) => state === "boarded");
    const ahead: ClashLeg[] = [];
    const out: SailedLeg[] = [];
    for (const clash of clashes) {
      const standing = crewClashPhase({
        legs: clash.legs,
        departureStartsAt: trip.startsAt,
        departureRollCallRecorded: recorded,
        now,
      });
      // A result at this departure's checkpoint answers "who is aboard" for them.
      if (standing?.phase === "out" && !crewAnswered.has(clash.personId)) {
        out.push({ clash, endsAt: standing.leg.endsAt });
      }
      if (standing?.phase === "ahead") ahead.push({ clash, startsAt: standing.leg.startsAt });
    }
    standings.set(trip.id, { ahead, out });
  }
  return standings;
}

// Crew rostered on two departures at once (H-20260916-may-one-hull-carry), invisible on both boats. Per leg by `crewClashPhase`:
// - `crew_clash` while still to sail: fix it on the crew editor.
// - `crew_clash_sailed` while out: points at the roll call.
// Information, never a gate. A missing diver always leads: this row is warning, after-dive rows are danger, and it is dated no earlier than the latest open count.
function pushCrewClashRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, timeZone, locale, t, now } = ctx;
  const { rollCallGaps, crewClashState } = ctx.wave;
  const boatNameOf = (trip: ClockTrip) =>
    trip.boatId ? ctx.wave.boatNames.get(trip.boatId) : null;
  const latestOpenAfterDiveCount = Math.max(
    0,
    ...rollCallGaps
      .filter((gap) => gap.diveNumber >= 1 && !gap.stale)
      .map((gap) => gap.endsAt.getTime()),
  );
  const standings = crewClashStandings(ctx);
  // Said once, on the earlier departure, naming the other (`sayEachClashOnce`). The later drops it only when the earlier is saying it.
  const startOrder = new Map(
    [...crewClashState.departures]
      .sort(departureClockOrder<ClockTrip>((trip) => trip.id, boatNameOf))
      .map((trip, index) => [trip.id, index]),
  );
  const sayAheadOnce = (tripId: string, ahead: readonly ClashLeg[]): ClashLeg[] =>
    ahead.filter(({ clash }) => {
      const partner = standings.get(clash.otherTripId);
      const partnerSaysIt = partner?.ahead.some(
        (leg) => leg.clash.personId === clash.personId && leg.clash.otherTripId === tripId,
      );
      if (!partnerSaysIt) return true;
      return (startOrder.get(tripId) ?? 0) < (startOrder.get(clash.otherTripId) ?? 0);
    });
  for (const trip of crewClashState.departures) {
    const standing = standings.get(trip.id);
    if (!standing) continue;
    const { out } = standing;
    const ahead = sayAheadOnce(trip.id, standing.ahead);
    const when = at(trip.startsAt, timeZone, locale);
    const departure = { tripId: trip.id, label: `${trip.title} · ${when}` };
    if (out.length > 0) {
      const returns = Math.max(...out.map((entry) => entry.endsAt.getTime()));
      actions.push({
        id: `crew-clash-sailed:${trip.id}`,
        kind: "crew_clash_sailed",
        urgency: "imminent",
        subject: trip.title,
        context: when,
        departure,
        aboutDeparture: true,
        detail: crewClashSailedDetailText(
          t,
          locale,
          out.map((entry) => entry.clash),
        ),
        actionLabel: openRollCallActionText(t),
        href: `/shop/${shopSlug}/trips/${trip.id}/manifest`,
        dueAt: new Date(Math.max(returns, latestOpenAfterDiveCount)),
      });
    }
    if (ahead.length > 0) {
      const sails = new Date(Math.min(...ahead.map((entry) => entry.startsAt.getTime())));
      actions.push({
        id: `crew-clash:${trip.id}`,
        kind: "crew_clash",
        urgency: urgencyFor(sails, now),
        subject: trip.title,
        context: when,
        departure,
        aboutDeparture: true,
        detail: crewClashDetailText(
          t,
          locale,
          ahead.map((entry) => entry.clash),
        ),
        actionLabel: openCrewActionText(t),
        href: `/shop/${shopSlug}/trips/${trip.id}?view=edit#crew`,
        dueAt: sails,
      });
    }
  }
}

/** Who is not accounted for: blocked divers aboard, open roll calls, crew on two boats. Pushed first because they lead. */
export function pushRollCallRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  pushBlockedAboardRows(actions, ctx);
  pushOpenCountRows(actions, ctx);
  pushCrewClashRows(actions, ctx);
}

/** One hull on two departures at once (H-20260916-may-one-hull-carry), said once like the crew clash. Information only. */
export function pushBoatClashRows(actions: TodayAction[], ctx: TodayRowsContext): void {
  const { shopSlug, timeZone, locale, t, now } = ctx;
  const { departures, boatClashes } = ctx.wave.crewClashState;
  const boatNameOf = (trip: ClockTrip) =>
    trip.boatId ? ctx.wave.boatNames.get(trip.boatId) : null;
  // Title then id, as the spine orders stations; id alone moved the row each seed.
  const ordered = [...departures].sort(
    departureClockOrder<ClockTrip>((trip) => trip.id, boatNameOf),
  );
  const position = new Map(ordered.map((trip, index) => [trip.id, index]));
  for (const trip of ordered) {
    const standing: BoatClash[] = (boatClashes.get(trip.id) ?? []).filter((clash) => {
      const partnerSaysIt =
        position.has(clash.otherTripId) &&
        boatClashes.get(clash.otherTripId)?.some((other) => other.otherTripId === trip.id);
      if (!partnerSaysIt) return true;
      return (position.get(trip.id) ?? 0) < (position.get(clash.otherTripId) ?? 0);
    });
    if (standing.length === 0) continue;
    const when = at(trip.startsAt, timeZone, locale);
    actions.push({
      id: `boat-clash:${trip.id}`,
      kind: "boat_clash",
      urgency: urgencyFor(trip.startsAt, now),
      subject: trip.title,
      context: when,
      departure: { tripId: trip.id, label: `${trip.title} · ${when}` },
      aboutDeparture: true,
      detail: boatClashDetailText(t, standing),
      actionLabel: openTripActionText(t),
      href: `/shop/${shopSlug}/trips/${trip.id}?view=edit`,
      dueAt: trip.startsAt,
    });
  }
}
