import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issueShopCard } from "@/db/boarding/readiness";
import { createBooking } from "@/db/bookings/bookings";
import { courses, tripsWithDeleted } from "@/db/schema/index";
import { listStaff, setTripCrew } from "@/db/trips/trips";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { issuedCardsForTrip, processingQuery } from "./agency-processing";

const ctx = fileScopedShopContext();

describe("the certification date typed into PADI", () => {
  it("is the day the course finished, not the later day somebody tapped Certify", async () => {
    const { db, shop } = ctx;
    const now = nowDate();
    const [course] = await db
      .insert(courses)
      .values({
        shopId: shop.id,
        title: "Open Water",
        slug: "review-ow-session-day",
        agency: "PADI",
        certifiesLevel: "open_water",
      })
      .returning();
    const startsAt = new Date(now.getTime() + 2 * DAY_MS);
    const [session] = await db
      .insert(tripsWithDeleted)
      .values({
        shopId: shop.id,
        title: "OW weekend",
        startsAt,
        endsAt: new Date(startsAt.getTime() + 3_600_000),
        capacity: 6,
        courseId: course.id,
      })
      .returning();
    const instructor = (await listStaff(db, shop.id)).find((s) => s.roles.includes("instructor"));
    if (!instructor) throw new Error("no instructor");
    await setTripCrew(db, shop.id, session.id, [instructor.person.id]);
    const seat = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: session.id,
      fullName: "Nadia Review Student",
      email: "nadia@review.example",
    });
    if (!seat.ok) throw new Error(`not booked: ${JSON.stringify(seat)}`);
    const finished = new Date(now.getTime() - 3 * DAY_MS);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: new Date(finished.getTime() - 3_600_000), endsAt: finished })
      .where(eq(tripsWithDeleted.id, session.id));
    const personId = seat.personId;
    const card = await issueShopCard(db, {
      kind: "level",
      shopId: shop.id,
      personId,
      tripId: session.id,
      level: "open_water",
      issuedByPersonId: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    });
    expect(card).not.toBeNull();
    const issued = (await issuedCardsForTrip(db, shop.id, session.id)).get(personId);
    if (!issued) throw new Error("no issued card");
    const query = processingQuery(
      issued,
      { fullName: "Nadia Review Student", dateOfBirth: "1995-01-02", email: null },
      { padiChecksEnabled: true, timezone: shop.timezone },
    );
    expect(query?.certifiedOn).toBe(calendarDateInTimezone(finished, shop.timezone));
  });
});
