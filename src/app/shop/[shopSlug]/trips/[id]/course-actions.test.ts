import { and, asc, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, cards, courses, personRoles, trips } from "@/db/schema";
import { ALL_ROLES, type Role } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { redirectedTo, SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { certifyDiverFromRosterAction } from "./course-actions";

const ctx = fileScopedShopContext();

async function studentSeat() {
  const [seat] = await ctx.db
    .select({ tripId: trips.id, bookingId: bookings.id, personId: bookings.personId })
    .from(trips)
    .innerJoin(bookings, and(eq(bookings.tripId, trips.id), eq(bookings.status, "booked")))
    .innerJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.isIntroCourse, false)))
    .where(
      and(
        eq(trips.shopId, ctx.shop.id),
        eq(bookings.participantType, "diver"),
        isNull(bookings.identityUnconfirmedAt),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(bookings.id))
    .limit(1);
  if (!seat) throw new Error("the seed has no student to certify");
  return seat;
}

async function signInHolding(role: Role) {
  const { db, shop } = ctx;
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  await db.update(personRoles).set({ role }).where(eq(personRoles.personId, personId));
  await signInAsPerson(personId);
}

describe("certifying a student from the roster", () => {
  it.each(ALL_ROLES.filter((role) => role !== "diver"))(
    "answers a %s as the permission says, and writes a card only when it admits them",
    async (role) => {
      const seat = await studentSeat();
      await signInHolding(role);
      const heldCards = () =>
        ctx.db.select({ id: cards.id }).from(cards).where(eq(cards.personId, seat.personId));
      const before = (await heldCards()).length;
      const form = new FormData();
      form.set("bookingId", seat.bookingId);
      form.set("personId", seat.personId);
      form.set("award", "nitrox");

      const to = await redirectedTo(() => certifyDiverFromRosterAction(seat.tripId, form));

      const admitted = ["owner", "manager", "instructor"].includes(role);
      const page = `/shop/${ctx.shop.slug}/trips/${seat.tripId}`;
      expect(to).toBe(
        admitted
          ? `${page}?notice=certified-awaiting-card&bid=${seat.bookingId}`
          : `${page}?notice=not-authorized`,
      );
      expect((await heldCards()).length).toBe(before + (admitted ? 1 : 0));
    },
  );

  it("refuses an award whose diver id is not an id", async () => {
    const seat = await studentSeat();
    await signInHolding("instructor");
    const form = new FormData();
    form.set("bookingId", seat.bookingId);
    form.set("personId", "not-a-uuid");
    form.set("award", "advanced_open_water");

    expect(await redirectedTo(() => certifyDiverFromRosterAction(seat.tripId, form))).toBe(
      `/shop/${ctx.shop.slug}/trips/${seat.tripId}`,
    );
  });
});
