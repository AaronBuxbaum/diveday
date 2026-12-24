import { and, asc, eq, sql } from "drizzle-orm";
import { arrivalTrailHighWater } from "@/db/boarding/arrival-provenance";
import { realignTripLinkExpiry } from "@/db/bookings/booking-capability-lifecycle";
import type { DbExecutor } from "@/db/client";
import { rewindowTripGearReservations } from "@/db/gear/gear";
import { asText } from "@/db/platform/sql-values";
import { rebindDepartureBoatSafetyTime } from "@/db/safety/boat-safety";
import { bookings, shops, type Trip, tripScheduleDays } from "@/db/schema";
import { tripReservationWindow } from "@/lib/gear/gear";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { meetingDayWindows, rollCallDayOf, rollCallDayStarts } from "@/lib/trips/trip-days";

/**
 * Edits a trip's own details/schedule/dives. Locks the trip row (mirroring
 * the booking-creation lock in `createBookingRecord`) so a concurrent
 * booking can't land between the active-booking count read and this
 * update — capacity can never end up below the party actually on the
 * manifest, and planned dives can never drop below a dive number staff have
 * already recorded a roll call against (CR-006). Both invariants fail
 * closed with a typed reason instead of silently discarding data.
 */
/**
 * What a saved edit's new times move with it, under the same trip lock: the
 * boat's safety record follows a new start, and the departure's live booking
 * links follow a new end.
 */
export async function followScheduleEdit(
  tx: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    before: Pick<Trip, "startsAt" | "endsAt">;
    after: Pick<Trip, "startsAt" | "endsAt">;
    now: Date;
  },
): Promise<{ startMoved: boolean; gearReleased: number }> {
  const { shopId, tripId, before, after, now } = input;
  const startMoved = after.startsAt.getTime() !== before.startsAt.getTime();
  const endMoved = after.endsAt.getTime() !== before.endsAt.getTime();
  if (startMoved) {
    await rebindDepartureBoatSafetyTime(tx, input);
  }
  if (endMoved) {
    await realignTripLinkExpiry(tx, { shopId, tripId, endsAt: after.endsAt, now });
  }
  if (!startMoved && !endMoved) return { startMoved, gearReleased: 0 };
  const timeZone = await shopTimeZone(tx, shopId);
  if (startMoved && !sameShopDay(before.startsAt, after.startsAt, timeZone)) {
    await forgetCheckInsForTheOldDay(tx, { shopId, tripId, now });
  }
  const gear = await rewindowTripGearReservations(tx, {
    shopId,
    tripId,
    window: tripReservationWindow(after, timeZone),
  });
  return { startMoved, gearReleased: gear.released };
}

function sameShopDay(a: Date, b: Date, timeZone: string): boolean {
  return calendarDateInTimezone(a, timeZone) === calendarDateInTimezone(b, timeZone);
}

async function forgetCheckInsForTheOldDay(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; now: Date },
): Promise<void> {
  await tx
    .update(bookings)
    .set({
      arrivalTrailAfterSeq: arrivalTrailHighWater,
      seatReopenedAt: input.now,
      runningLateAt: null,
    })
    .where(and(eq(bookings.tripId, input.tripId), eq(bookings.shopId, input.shopId)));
}

/** Replaces a departure's meeting days; `true` when any day's window changed. */
export async function replaceScheduleDays(
  tx: DbExecutor,
  tripId: string,
  after: readonly { startsAt: Date; endsAt: Date }[],
): Promise<boolean> {
  const before = await tx
    .select({
      dayNumber: tripScheduleDays.dayNumber,
      startsAt: tripScheduleDays.startsAt,
      endsAt: tripScheduleDays.endsAt,
      startsAtMicros:
        sql`((extract(epoch from ${tripScheduleDays.startsAt}) * 1000000)::bigint)::text`.mapWith(
          asText,
        ),
      endsAtMicros:
        sql`((extract(epoch from ${tripScheduleDays.endsAt}) * 1000000)::bigint)::text`.mapWith(
          asText,
        ),
    })
    .from(tripScheduleDays)
    .where(eq(tripScheduleDays.tripId, tripId))
    .orderBy(asc(tripScheduleDays.dayNumber))
    .for("update");
  const changed =
    before.length !== after.length ||
    before.some((day, index) => {
      const next = after[index];
      return (
        !next ||
        day.startsAtMicros !== String(BigInt(next.startsAt.getTime()) * 1000n) ||
        day.endsAtMicros !== String(BigInt(next.endsAt.getTime()) * 1000n)
      );
    });
  // Keep the existing normalization of any non-consecutive stored day numbers.
  if (after.length > 0 && !changed && before.every((day, index) => day.dayNumber === index + 1)) {
    return false;
  }
  await tx.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, tripId));
  await tx
    .insert(tripScheduleDays)
    .values(after.map((day, index) => ({ tripId, ...day, dayNumber: index + 1 })));
  return changed;
}

/** {@link movedCountedMeetingDay} against the stored days, as `editTrip`'s refusal. */
export async function countedMeetingDayMoved(
  tx: DbExecutor,
  trip: { startsAt: Date; endsAt: Date },
  tripId: string,
  patch: { scheduleDays?: readonly { startsAt: Date; endsAt: Date }[] },
  marks: readonly { occurredAt: Date }[],
) {
  if (!patch.scheduleDays) return null;
  const current = await tx
    .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
    .from(tripScheduleDays)
    .where(eq(tripScheduleDays.tripId, tripId))
    .orderBy(asc(tripScheduleDays.dayNumber));
  const dayNumber = movedCountedMeetingDay(
    meetingDayWindows(trip, current),
    patch.scheduleDays,
    marks.map((row) => row.occurredAt),
  );
  return dayNumber === null
    ? null
    : ({ ok: false, reason: "meeting_day_has_roll_call", detail: { dayNumber } } as const);
}

/**
 * **The first counted meeting day an edit would move or remove**, 1-based, or `null`. A roll-call
 * result belongs to the meeting day
 * it was taken on (`rollCallDayOf`), so an edit may not change the window of
 * a day with a result on it, drop that day, or file any result under another
 * day. A one-day trip's own times are not meeting days and stay editable.
 */
function movedCountedMeetingDay(
  before: readonly { startsAt: Date; endsAt: Date }[],
  after: readonly { startsAt: Date; endsAt: Date }[],
  marks: readonly Date[],
): number | null {
  if (marks.length === 0 || (before.length <= 1 && after.length <= 1)) return null;
  const beforeStarts = rollCallDayStarts(before);
  const afterStarts = rollCallDayStarts(after);
  let moved: number | null = null;
  for (const at of marks) {
    const day = rollCallDayOf(beforeStarts, at);
    const was = before[day];
    const now = after[day];
    const same =
      was !== undefined &&
      now !== undefined &&
      was.startsAt.getTime() === now.startsAt.getTime() &&
      was.endsAt.getTime() === now.endsAt.getTime() &&
      rollCallDayOf(afterStarts, at) === day;
    if (!same && (moved === null || day + 1 < moved)) moved = day + 1;
  }
  return moved;
}

export async function shopTimeZone(tx: DbExecutor, shopId: string) {
  const [shop] = await tx
    .select({ timeZone: shops.timezone })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  if (!shop) throw new Error("shopTimeZone: the departure's shop is missing");
  return shop.timeZone;
}
