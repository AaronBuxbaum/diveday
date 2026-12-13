import { and, eq } from "drizzle-orm";
import { includingRemoved, peopleWithRemoved, trips } from "@/db/schema";
import { weekdaySetFrom } from "@/lib/trips/recurrence";
import type { seededShopContext } from "@/test/db";
import type { NewTripSeries } from "./trips";

/**
 * Every fixture is anchored in the shop's own zone (the seed's
 * `America/New_York`) with an explicit `endsOn`, so a test asserting an exact
 * set of dates is asserting the cadence rather than today's date plus the
 * horizon. The open-ended cases — which are the point of the feature — assert
 * on counts and on what a roll does, never on a fixed list.
 */
export const TZ = "America/New_York";
export const SUN = 0;
export const MON = 1;
export const TUE = 2;
export const WED = 3;
export const THU = 4;
export const SAT = 6;

/** 11:00Z is 07:00 in the shop's summer zone — a real morning departure. */
export const at = (iso: string) => new Date(iso);

export function seriesInput(overrides: Partial<NewTripSeries> & { shopId: string }): NewTripSeries {
  return {
    title: "Saturday Two-Tank",
    capacity: 12,
    plannedDives: 2,
    frequency: "weekly",
    intervalWeeks: 1,
    weekdays: weekdaySetFrom([SAT]),
    anchorDate: "2030-09-07",
    endsOn: null,
    timeZone: TZ,
    template: {
      startsAt: at("2030-09-07T11:00:00.000Z"),
      endsAt: at("2030-09-07T15:00:00.000Z"),
    },
    ...overrides,
  };
}

/** The shop-local dates a series has on the board, in order. */
export async function occurrenceDatesOf(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  seriesId: string,
) {
  // Live rows only: this asks what is *on the board* for the series, and a
  // deleted departure keeps its row and its occurrence date (ADR
  // 20260820-every-delete-is-soft). Reading the tombstone here would make the
  // deleted-date test pass for the wrong reason — and, worse, hide the roll
  // inserting a fresh live row for the same date, which is the thing it guards.
  const rows = await db
    .select({ date: trips.seriesOccurrenceDate })
    .from(trips)
    .where(eq(trips.seriesId, seriesId));
  return rows
    .map((row) => row.date)
    .filter((date): date is string => date !== null)
    .sort();
}

/** The seeded owner, who makes the series-wide calls in these tests. */
export async function ownerId(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  shopId: string,
) {
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.fullName, "Dana Reyes")))
    .limit(1);
  if (!owner) throw new Error("seeded owner missing");
  return owner.id;
}
