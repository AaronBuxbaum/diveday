import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { addDiverNote, addInternalNote } from "@/db/platform/internal-notes";
import { bookings, internalNotes, tripHelpRequests, tripRequirements } from "@/db/schema/index";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertCard, insertInterest, insertPerson } from "@/test/rows";
import { getTripGuests } from "./store";

const fileCtx = fileScopedShopContext();

async function context() {
  const { db, shop } = fileCtx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = trips.find((entry) => entry.title.startsWith("Two-Tank Reef — Molasses"));
  if (!trip) throw new Error("demo reef trip missing");
  return { db, shop, tripId: trip.id };
}

async function guestsFor(
  ctx: Awaited<ReturnType<typeof context>>,
  filters: Parameters<typeof getTripGuests>[3] = {},
) {
  const guests = await getTripGuests(ctx.db, ctx.shop, ctx.tripId, filters);
  if (!guests) throw new Error("guests missing for the seeded trip");
  return guests;
}

async function firstDiver(ctx: Awaited<ReturnType<typeof context>>) {
  const row = (await guestsFor(ctx)).roster.find(
    (entry) => entry.booking.participantType === "diver",
  );
  if (!row) throw new Error("demo reef trip has no diver aboard");
  return row;
}

describe("getTripGuests", () => {
  it("answers null for a trip that is not this shop's", async () => {
    const { db, shop } = await context();
    expect(await getTripGuests(db, shop, "00000000-0000-4000-8000-000000000000")).toBeNull();
  });

  /**
   * The four booking-keyed Maps the page used to re-key by hand. The roster is
   * the spine of the diver section and each of these hangs off it, so a key that
   * does not name a booking on this trip is a card rendering somebody else's
   * readiness.
   */
  describe("the per-booking indexes", () => {
    it("keys readiness and waiver detail by a booking on this trip", async () => {
      const guests = await guestsFor(await context());
      const rosterIds = new Set(guests.roster.map((row) => row.booking.id));
      for (const bookingId of guests.byBooking.readiness.keys()) {
        expect(rosterIds.has(bookingId)).toBe(true);
      }
      for (const bookingId of guests.byBooking.waiver.keys()) {
        expect(rosterIds.has(bookingId)).toBe(true);
      }
    });

    it("carries a nitrox entry only for a diver who asked for it", async () => {
      const ctx = await context();
      const { booking } = await firstDiver(ctx);
      await ctx.db.update(bookings).set({ wantsNitrox: true }).where(eq(bookings.id, booking.id));
      const { nitrox } = (await guestsFor(ctx)).byBooking;
      expect([...nitrox]).toEqual([
        [booking.id, { requested: true, approved: expect.any(Boolean) }],
      ]);
    });

    /**
     * Three staff-note entry points, one system: a diver-record note shows on
     * Guests for the same booking, but is edited on the diver record — so this
     * roster must not offer a delete that would silently do nothing.
     */
    it("merges both note scopes and marks only booking notes deletable", async () => {
      const ctx = await context();
      const { booking, person } = await firstDiver(ctx);
      const by = { shopId: ctx.shop.id, actorPersonId: person.id };
      const older = await addDiverNote(ctx.db, {
        ...by,
        personId: person.id,
        body: "On the diver record",
      });
      if (!older) throw new Error("the diver note was refused");
      await ctx.db
        .update(internalNotes)
        .set({ createdAt: new Date("2020-01-01T00:00:00Z") })
        .where(eq(internalNotes.id, older.id));
      await addInternalNote(ctx.db, {
        ...by,
        tripId: ctx.tripId,
        bookingId: booking.id,
        body: "On this booking",
      });
      const rows = (await guestsFor(ctx)).notesByBooking.get(booking.id);
      expect(rows?.map((row) => [row.note.body, row.deletable])).toEqual([
        ["On the diver record", false],
        ["On this booking", true],
      ]);
    });
  });

  describe("the last-minute pipeline", () => {
    it("matches the list against this departure's day in the shop's own zone", async () => {
      const guests = await guestsFor(await context());
      expect(guests.tripDateIso).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const match of guests.lastMinute.matched) {
        expect(match.person.id).toBeTruthy();
      }
    });

    /**
     * The panel reads the specialty cards the send reads: on a departure that asks for a Night
     * card, the joiner who
     * holds one is listed and the one who does not is left out, where the panel
     * used to drop both because it never read the cards at all.
     */
    it("lists a joiner who holds the departure's specialty card, and leaves out one who does not", async () => {
      const ctx = await context();
      const { db, shop, tripId } = ctx;
      await db
        .insert(tripRequirements)
        .values({
          tripId,
          shopId: shop.id,
          minimumCertificationLevel: "open_water",
          requiredSpecialties: ["night"],
        })
        .onConflictDoUpdate({
          target: tripRequirements.tripId,
          set: { minimumCertificationLevel: "open_water", requiredSpecialties: ["night"] },
        });
      const joiner = async (fullName: string, night: boolean) => {
        const person = await insertPerson(db, shop.id, {
          fullName,
          email: `${fullName.split(" ")[0]}@example.com`.toLowerCase(),
        });
        await insertCard(
          db,
          { shopId: shop.id, personId: person.id },
          {
            reviewedAt: nowDate(),
            reviewedByPersonId: person.id,
            kind: "level",
            agency: "padi",
            level: "open_water",
            identifier: `OW-${person.id.slice(0, 8)}`,
            status: "verified",
          },
        );
        if (night) {
          await insertCard(
            db,
            { shopId: shop.id, personId: person.id },
            {
              reviewedAt: nowDate(),
              reviewedByPersonId: person.id,
              kind: "specialty",
              agency: "padi",
              specialty: "night",
              identifier: `N-${person.id.slice(0, 8)}`,
              status: "verified",
            },
          );
        }
        await insertInterest(db, {
          shopId: shop.id,
          scope: "anytime",
          askedBy: "diver",
          personId: person.id,
        });
        return person.id;
      };
      const holder = await joiner("Noor Holder", true);
      const without = await joiner("Wes Without", false);

      const ids = (await guestsFor(ctx)).lastMinute.recipients.map(({ person }) => person.id);
      expect(ids).toContain(holder);
      expect(ids).not.toContain(without);
    });

    it("never offers a seat to somebody the requirements would refuse", async () => {
      const guests = await guestsFor(await context());
      // Recipients are the eligible subset of the date-matched list, never more.
      const matchedIds = new Set(guests.lastMinute.matched.map((entry) => entry.person.id));
      for (const recipient of guests.lastMinute.recipients) {
        expect(matchedIds.has(recipient.person.id)).toBe(true);
      }
      expect(guests.lastMinute.recipients.length).toBeLessThanOrEqual(
        guests.lastMinute.matched.length,
      );
    });

    it("shows the promote panel only when there is somebody to promote to", async () => {
      const guests = await guestsFor(await context());
      expect(guests.lastMinute.showPromote).toBe(
        guests.lastMinute.matched.length > 0 || guests.lastMinute.promos.length > 0,
      );
    });
  });

  describe("what the fix list reads beyond the roster", () => {
    it("carries a seat's open help request, keyed by its booking", async () => {
      const ctx = await context();
      const first = (await guestsFor(ctx)).roster[0];
      if (!first) throw new Error("demo reef trip has no roster");
      await ctx.db.insert(tripHelpRequests).values({
        shopId: ctx.shop.id,
        tripId: ctx.tripId,
        bookingId: first.booking.id,
        kind: "find_group",
        status: "requested",
      });
      const guests = await guestsFor(ctx);
      expect(guests.fixListFacts.helpRequestByBooking.get(first.booking.id)?.kind).toBe(
        "find_group",
      );
      const rosterIds = new Set(guests.roster.map((row) => row.booking.id));
      for (const key of [
        ...guests.fixListFacts.helpRequestByBooking.keys(),
        ...guests.fixListFacts.openOrderByBooking.keys(),
        ...guests.fixListFacts.nextReminderAtByBooking.keys(),
      ]) {
        expect(rosterIds.has(key)).toBe(true);
      }
    });
  });

  describe("the returning-diver picker", () => {
    it("stays closed when nothing was typed", async () => {
      const guests = await guestsFor(await context(), { diverQuery: "   " });
      expect(guests.diverQuery).toBe("");
      expect(guests.diverCandidates).toEqual([]);
    });

    it("finds returning divers on a full boat too, to wait-list them", async () => {
      const { db, shop } = fileCtx;
      const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
      const full = trips.find((entry) => entry.title === "Wreck Trip — Spiegel Grove");
      if (!full) throw new Error("demo full trip missing");
      const guests = await guestsFor({ db, shop, tripId: full.id }, { diverQuery: "a" });
      expect(guests.trip.booked).toBeGreaterThanOrEqual(guests.trip.capacity);
      expect(guests.diverCandidates.length).toBeGreaterThan(0);
      // A full boat's picker puts the diver on who's waiting,
      // and still never offers someone already holding a seat.
      const seated = new Set(guests.roster.map((row) => row.booking.personId));
      expect(guests.diverCandidates.some((c) => seated.has(c.person.id))).toBe(false);
    });

    it("looks for similar divers only when a name needs confirming", async () => {
      const ctx = await context();
      expect((await guestsFor(ctx)).confirmMatches).toEqual([]);
      const withName = await guestsFor(ctx, { confirmName: "Priya" });
      expect(Array.isArray(withName.confirmMatches)).toBe(true);
    });
  });
});
