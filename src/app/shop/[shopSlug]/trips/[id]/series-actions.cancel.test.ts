import { describe, expect, it } from "vitest";
import { firstRow } from "@/lib/platform/must-exist";
import "@/test/fake-analytics";
import { createBookingParty } from "@/db/bookings/bookings";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { createTripSeries, getTripSeriesById } from "@/db/trips/trips";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { wallTimeToUtc } from "@/lib/time/zoned";
import { EVERY_WEEKDAY } from "@/lib/trips/recurrence";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

/** **"Cancel every upcoming date" says what it did**. */

import { signInAsPerson } from "@/test/harness";
import { cancelSeriesAction } from "./series-actions";

describe("cancelling a run whose only upcoming date is underway", () => {
  it("says the date still stands, not that nothing went through", async () => {
    const { db, shop } = ctx;
    const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    await signInAsPerson(owner, { claims: { roles: ["owner"] } });
    const date = shiftCalendarDate(calendarDateInTimezone(nowDate(), shop.timezone), 3);
    const [year, month, day] = date.split("-").map(Number);
    const startsAt = wallTimeToUtc({ year, month, day, hour: 8, minute: 0 }, shop.timezone);
    const endsAt = wallTimeToUtc({ year, month, day, hour: 12, minute: 0 }, shop.timezone);
    const series = await createTripSeries(db, {
      shopId: shop.id,
      title: "One Last Run",
      capacity: 8,
      plannedDives: 2,
      frequency: "weekly",
      intervalWeeks: 1,
      weekdays: EVERY_WEEKDAY,
      anchorDate: date,
      endsOn: date,
      timeZone: shop.timezone,
      template: { startsAt, endsAt },
    });
    const [only] = series?.trips ?? [];
    if (!series || !only) throw new Error("series not created");
    const party = await createBookingParty(db, [
      {
        actor: "staff" as const,
        shopId: shop.id,
        tripId: only.id,
        fullName: "Early Boarder",
        email: "early.boarder@example.com",
      },
    ]);
    if (!party.ok) throw new Error("could not book the date");
    // Boarding has begun: the date is underway and cannot be called off.
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: only.id,
      bookingId: firstRow(party.bookings, "the boarder's booking").bookingId,
      recordedByPersonId: owner,
      status: "boarded",
      checkpoint: "departure",
      occurredAt: nowDate(),
    });

    const to = await redirectedTo(() =>
      cancelSeriesAction({ tripId: only.id, seriesId: series.series.id }),
    );
    expect(to).toContain("notice=series-cancelled-partly");
    expect(to).not.toContain("series-error");
    // The repeat did stop, which is what the notice owes the staffer.
    expect((await getTripSeriesById(db, shop.id, series.series.id))?.endsOn).not.toBeNull();
  });
});
