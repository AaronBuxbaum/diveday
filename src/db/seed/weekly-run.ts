import { and, eq } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { crewWithScheduledShifts } from "@/db/crew-and-boats/crew-shift-scheduling";
import {
  boats,
  diveSites,
  includingDeleted,
  shops,
  tripAssignments,
  tripSeriesCrew,
  tripsWithDeleted,
} from "@/db/schema";
import { createTripSeries, deleteTrip } from "@/db/trips/trips";
import { crewBusyElsewhere } from "@/db/trips/trips-crew";
import {
  type CalendarDate,
  calendarDateInTimezone,
  calendarDateWeekday,
  calendarDaysBetween,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { SERIES_HORIZON_DAYS, weekdaySetFrom } from "@/lib/trips/recurrence";
import { at, DEMO_SHOP_TIMEZONE } from "./clock";

/**
 * **The demo's weekly boat**. A shop's most ordinary
 * shape is the boat that goes every Saturday with the same skipper and
 * divemaster, and the demo had none: every departure read "One-time
 * departure", while the product page sells repeating trips that keep going.
 *
 * One open-ended Saturday run, written through the schedule builder's own
 * doors so it is exactly what a shop that set one up would have:
 * `createTripSeries` materializes the horizon, the run gets a standing crew
 * (`trip_series_crew`, seated on each date using the same clash check as the
 * live writer), and the Saturday Mantis
 * II is hauled out for her annual survey, plus any Saturday the crew are out
 * is deleted with `deleteTrip`, which leaves the skip the nightly roll honors.
 * A Saturday whose standing crew are out on a longer boat is not deleted: the
 * shop puts a relief on the regular boat for that date alone
 * which also shows that each date's crew is editable on its own.
 *
 * **Staffed to the shop's own ratio**: sixteen seats on one
 * in-water guide read "Under target" from the seventh booking, a warning the
 * first prospect to book would not have caused. The run sells twelve seats
 * and stands two guides on them, so `divers_per_divemaster`'s default of six
 * is met by every booking the boat can take.
 */
/** Named for the two sites its dives visit, in order. */
export const DEMO_WEEKLY_RUN_TITLE = "Saturday Two-Tank — Benwood & Christ of the Abyss";

/** The shop roles that put someone in the water as a guide. */
const IN_WATER_ROLES = ["instructor", "assistant_instructor", "divemaster"];

/** Seats the run sells: two guides at the default six divers per divemaster. */
const RUN_SEATS = 12;

/** Saturday, in `calendarDateWeekday`'s Sunday-zero count. */
const SATURDAY = 6;

/**
 * The Saturday Mantis II is hauled out for her annual survey: the one closest
 * to the second week of September, after the summer season and before the
 * winter one, among the run's dates after its first. A run whose horizon
 * passed September, or stops short of it, loses the date nearest to it, so the
 * demo always shows a gap in the run. Pure, so the choice is tested on its own.
 */
export function surveySaturday(firstRun: CalendarDate): CalendarDate {
  const horizonEnd = shiftCalendarDate(firstRun, SERIES_HORIZON_DAYS);
  const year = Number(firstRun.slice(0, 4));
  const surveys = [year - 1, year, year + 1].map(secondWeekOfSeptemberSaturday);
  const distance = (saturday: CalendarDate) =>
    Math.min(...surveys.map((survey) => Math.abs(calendarDaysBetween(saturday, survey))));
  let closest = shiftCalendarDate(firstRun, 7);
  for (let saturday = closest; saturday <= horizonEnd; saturday = shiftCalendarDate(saturday, 7)) {
    if (distance(saturday) < distance(closest)) closest = saturday;
  }
  return closest;
}

/** The Saturday that falls on September 8–14 of `year`. */
function secondWeekOfSeptemberSaturday(year: number): CalendarDate {
  const eighth = `${year}-09-08`;
  return shiftCalendarDate(eighth, (SATURDAY - calendarDateWeekday(eighth) + 7) % 7);
}

/** Days from the shop's today to the next Saturday, never today itself. */
function daysToNextSaturday(today: CalendarDate): number {
  const ahead = (SATURDAY - calendarDateWeekday(today) + 7) % 7;
  return ahead === 0 ? 7 : ahead;
}

/**
 * Divers the run may sell on a date with this many in-water guides: the shop's
 * own ratio, never more than the run's twelve seats. `null` when no guide is
 * free, since a trip holds at least one seat.
 */
export function guideSeats(guides: number, ratio: number): number | null {
  const seats = Math.min(RUN_SEATS, guides * ratio);
  return seats > 0 ? seats : null;
}

export async function seedWeeklyRun(
  db: DbExecutor,
  shopId: string,
  ctx: {
    initialStaffRota: boolean;
    skipperId: string | undefined;
    /** The standing in-water guides: two cover twelve divers at the default ratio. */
    divemasterIds: readonly string[];
    /**
     * Staff who step onto a date a standing member is busy on, in the order
     * tried, with the shop roles each holds: a place goes only to someone who
     * holds the role it needs.
     */
    reliefs: readonly { personId: string; roles: readonly string[] }[];
  },
): Promise<void> {
  // The schedule builder's doors take the app database; the seed runs on it
  // or on one transaction, and both carry `transaction`.
  const app = db as AppDb;
  const today = calendarDateInTimezone(nowDate(), DEMO_SHOP_TIMEZONE);
  const ahead = daysToNextSaturday(today);
  const firstRun = shiftCalendarDate(today, ahead);
  const [boat] = await db
    .select({ id: boats.id })
    .from(boats)
    .where(and(eq(boats.shopId, shopId), eq(boats.name, "Mantis II")))
    .limit(1);
  const sites = new Map(
    (
      await db
        .select({ id: diveSites.id, name: diveSites.name })
        .from(diveSites)
        .where(eq(diveSites.shopId, shopId))
    ).map((site) => [site.name, site.id]),
  );
  const created = await createTripSeries(app, {
    shopId,
    title: DEMO_WEEKLY_RUN_TITLE,
    description: "The shop's regular Saturday boat: a shallow wreck, then the statue.",
    capacity: RUN_SEATS,
    plannedDives: 2,
    dives: [
      { title: "Benwood Wreck", diveSiteId: sites.get("Benwood Wreck") ?? null },
      { title: "Christ of the Abyss", diveSiteId: sites.get("Christ of the Abyss") ?? null },
    ],
    priceCents: 9500,
    boatId: boat?.id ?? null,
    frequency: "weekly",
    intervalWeeks: 1,
    weekdays: weekdaySetFrom([SATURDAY]),
    anchorDate: firstRun,
    endsOn: null,
    timeZone: DEMO_SHOP_TIMEZONE,
    template: { startsAt: at(ahead, 8, 0), endsAt: at(ahead, 12, 0) },
  });
  if (!created) throw new Error("seed: the weekly Saturday run was refused");
  const { series } = created;
  const [target] = await db
    .select({ ratio: shops.diversPerDivemaster })
    .from(shops)
    .where(eq(shops.id, shopId));
  const ratio = target?.ratio ?? 6;

  // The skipper and the divemasters sail every Saturday: the run's own record
  // of it, then each date asked whether they are free in its hours.
  const crew = [
    ...(ctx.skipperId ? [{ personId: ctx.skipperId, tripRole: "captain" as const }] : []),
    ...ctx.divemasterIds.map((personId) => ({ personId, tripRole: "divemaster" as const })),
  ];
  const calledOff: string[] = ctx.skipperId ? [] : created.trips.map((trip) => trip.id);
  if (crew.length > 0) {
    await db
      .insert(tripSeriesCrew)
      .values(crew.map((member) => ({ shopId, seriesId: series.id, ...member })));
    for (const trip of created.trips) {
      // These are new fictional fixture rows, before the fixture's rota is
      // built. Ask the same clash predicate as the live writer, then create
      // the shifts for the resulting assignments in seedStaffRoster.
      const days = [{ startsAt: trip.startsAt, endsAt: trip.endsAt }];
      const busy = await crewBusyElsewhere(
        db,
        shopId,
        trip.id,
        crew.map((c) => c.personId),
        days,
      );
      const onShift = ctx.initialStaffRota
        ? new Set(crew.map((member) => member.personId))
        : await crewWithScheduledShifts(
            db,
            shopId,
            days,
            crew.map((member) => member.personId),
          );
      const seated = crew
        .filter((member) => !busy.has(member.personId) && onShift.has(member.personId))
        .map((c) => c.personId);
      if (seated.length) {
        await db
          .insert(tripAssignments)
          .values(
            crew
              .filter((member) => seated.includes(member.personId))
              .map((member) => ({ shopId: shopId, tripId: trip.id, ...member })),
          );
      }
      // A Saturday a standing member is out on a longer boat keeps its crew
      // by a relief, the way a shop fills it, rather than sailing short or
      // being deleted.
      const absent = crew.filter((member) => !seated.includes(member.personId));
      const roster: { personId: string; tripRole: (typeof crew)[number]["tripRole"] }[] =
        crew.filter((member) => seated.includes(member.personId));
      // The first relief who is free in the date's hours takes each place:
      // The live writer refuses a person who is out on another boat.
      for (const member of absent) {
        let placed = false;
        const needs = member.tripRole === "captain" ? ["captain"] : IN_WATER_ROLES;
        const holders = ctx.reliefs.filter((relief) =>
          relief.roles.some((role) => needs.includes(role)),
        );
        for (const { personId: relief } of holders) {
          if (roster.some((entry) => entry.personId === relief)) continue;
          const reliefBusy = await crewBusyElsewhere(db, shopId, trip.id, [relief], days);
          const reliefOnShift =
            ctx.initialStaffRota ||
            (await crewWithScheduledShifts(db, shopId, days, [relief])).has(relief);
          if (!reliefBusy.has(relief) && reliefOnShift) {
            await db.insert(tripAssignments).values({
              shopId,
              tripId: trip.id,
              personId: relief,
              tripRole: member.tripRole,
            });
            roster.push({ personId: relief, tripRole: member.tripRole });
            placed = true;
            break;
          }
        }
        // A date nobody is free to guide sells only what its guides cover, the
        // way a shop caps a day it cannot staff. A date no captain is free to
        // skipper is called off, as a shop does: an instructor is not a
        // captain, and the boat does not sail without one.
        if (!placed && member.tripRole === "captain") {
          calledOff.push(trip.id);
          break;
        }
      }
      if (!calledOff.includes(trip.id)) {
        const guides = roster.filter((entry) => entry.tripRole === "divemaster").length;
        const seats = guideSeats(guides, ratio);
        // No guide free at all sells nothing, and a trip holds at least one
        // seat (trips_capacity_range), so the date is called off instead.
        if (seats === null) calledOff.push(trip.id);
        else
          await db
            .update(tripsWithDeleted)
            .set({ capacity: seats })
            .where(eq(tripsWithDeleted.id, trip.id));
      }
    }
  }

  const closed = surveySaturday(firstRun);
  const [survey] = await db
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(
      and(
        eq(tripsWithDeleted.seriesId, series.id),
        eq(tripsWithDeleted.seriesOccurrenceDate, closed),
      ),
    )
    .limit(1);
  for (const tripId of new Set([...calledOff, ...(survey ? [survey.id] : [])])) {
    const outcome = await deleteTrip(app, shopId, tripId);
    if (!outcome.ok) throw new Error(`seed: a Saturday the run skips stayed (${outcome.reason})`);
  }
}
