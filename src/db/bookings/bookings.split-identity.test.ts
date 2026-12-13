import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as readinessModule from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import { listTripActivity } from "@/db/platform/operations";
import {
  bookings,
  courses,
  internalNotes,
  peopleWithRemoved,
  tripsWithDeleted,
  waiverRecords,
} from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { issueWaiverRequest } from "@/db/waivers/waivers";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { diverSignatureFields } from "@/test/waiver-signature";
import {
  createBooking,
  movableSameNameSeats,
  sameNameHeldSeats,
  splitBookingIdentity,
} from "./bookings";
import { bookVisitor, seededContextFor } from "./bookings.test-support";

const ctx = fileScopedShopContext();
const seededContext = seededContextFor(ctx);

describe("createBooking identity safeguard (H-20260724-one-person-per-email)", () => {
  async function nightTrip(db: AppDb, shopId: string) {
    const trips = await upcomingTripsWithCounts(db, shopId);
    const night = trips.find((t) => t.title.startsWith("Night Dive"));
    if (!night) throw new Error("night trip missing");
    return night;
  }

  async function identityFlag(db: AppDb, bookingId: string) {
    const [row] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    return row?.identityUnconfirmedAt ?? null;
  }

  async function counterStaffer(db: AppDb, shopId: string) {
    const [staffer] = await listStaff(db, shopId);
    if (!staffer) throw new Error("expected seeded staff");
    return staffer.person;
  }
  describe("splitBookingIdentity (not the same person)", () => {
    async function releaseBehindHold(db: AppDb, input: { shopId: string; bookingId: string }) {
      const [seat] = await db
        .select({ at: bookings.identityUnconfirmedAt })
        .from(bookings)
        .where(eq(bookings.id, input.bookingId));
      await db
        .update(bookings)
        .set({ identityUnconfirmedAt: null })
        .where(eq(bookings.id, input.bookingId));
      const issued = await issueWaiverRequest(db, input);
      await db
        .update(bookings)
        .set({ identityUnconfirmedAt: seat?.at ?? null })
        .where(eq(bookings.id, input.bookingId));
      return issued;
    }

    async function heldSeat(db: AppDb, shopId: string, openId: string) {
      const night = await nightTrip(db, shopId);
      const first = await bookVisitor(db, shopId, openId);
      if (!first.ok) throw new Error("setup booking failed");
      const shared = await createBooking(db, {
        actor: "staff",
        shopId,
        tripId: night.id,
        personId: first.personId,
        fromNameMatch: { typedName: "Ben Quinn" },
      });
      if (!shared.ok) throw new Error("held-seat booking failed");
      return { night, nora: first.personId, shared };
    }

    /**
     * **Who the new record is, beyond a name**. A minor split
     * off a parent's booking with no date of birth reads as an adult, so the
     * minimum-age check and the guardian rule both fail open on them.
     */
    describe("what the staffer says about the new diver", () => {
      async function ageGate(db: AppDb, shopId: string, tripId: string, minimumAge: number) {
        const [course] = await db
          .insert(courses)
          .values({
            shopId,
            title: `Split age gate ${tripId}`,
            slug: `split-age-gate-${tripId}`,
            minimumAge,
          })
          .returning();
        if (!course) throw new Error("course setup failed");
        await db
          .update(tripsWithDeleted)
          .set({ courseId: course.id })
          .where(eq(tripsWithDeleted.id, tripId));
      }

      it("asks for a date of birth when the seat is on a course with a minimum age", async () => {
        const { db, shop, open } = await seededContext();
        const { night, shared } = await heldSeat(db, shop.id, open.id);
        await ageGate(db, shop.id, night.id, 12);
        const staffer = await counterStaffer(db, shop.id);
        const input = {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
        };
        const before = await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved);

        expect(await splitBookingIdentity(db, input)).toEqual({
          ok: false,
          reason: "date_of_birth_required",
        });
        expect(await splitBookingIdentity(db, { ...input, dateOfBirth: "   " })).toEqual({
          ok: false,
          reason: "date_of_birth_required",
        });
        // A refusal leaves the seat held and writes no orphan person.
        expect(await identityFlag(db, shared.bookingId)).not.toBeNull();
        expect(await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved)).toHaveLength(
          before.length,
        );
      });

      /**
       * **A blank date never reads as an adult on its own** (H-20261007-held-seat-split-into). The
       * split is for someone who is not the matched diver, and the
       * usual one is a minor booked with a parent's email: on a plain charter
       * the date used to be optional, and a record with none passes the
       * guardian rule as an adult.
       */
      it("refuses a split with neither a date of birth nor an 18-or-older answer, on any departure", async () => {
        const { db, shop, open } = await seededContext();
        const { shared } = await heldSeat(db, shop.id, open.id);
        const staffer = await counterStaffer(db, shop.id);
        const input = {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
        };
        const before = await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved);

        expect(await splitBookingIdentity(db, input)).toEqual({
          ok: false,
          reason: "age_unstated",
        });
        expect(
          await splitBookingIdentity(db, { ...input, dateOfBirth: " ", adultAttested: false }),
        ).toEqual({ ok: false, reason: "age_unstated" });
        expect(await identityFlag(db, shared.bookingId)).not.toBeNull();
        expect(await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved)).toHaveLength(
          before.length,
        );
      });

      it("files the 18-or-older answer with the staffer who gave it", async () => {
        const { db, shop, open } = await seededContext();
        const { shared } = await heldSeat(db, shop.id, open.id);
        const staffer = await counterStaffer(db, shop.id);
        const result = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
        });
        if (!result.ok) throw new Error(`split refused: ${result.reason}`);
        const [created] = await db
          .select()
          .from(peopleWithRemoved)
          .where(eq(peopleWithRemoved.id, result.personId));
        expect(created?.dateOfBirth).toBeNull();
        expect(created?.adultAttestedAt).toBeInstanceOf(Date);
        expect(created?.adultAttestedByPersonId).toBe(staffer.id);
      });

      it("keeps the date and no 18-or-older answer when the staffer gave both", async () => {
        const { db, shop, open } = await seededContext();
        const { shared } = await heldSeat(db, shop.id, open.id);
        const staffer = await counterStaffer(db, shop.id);
        const result = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          dateOfBirth: "2012-06-01",
          adultAttested: true,
        });
        if (!result.ok) throw new Error(`split refused: ${result.reason}`);
        const [created] = await db
          .select()
          .from(peopleWithRemoved)
          .where(eq(peopleWithRemoved.id, result.personId));
        // The date says minor; an answer saying otherwise is not kept beside it.
        expect(created?.dateOfBirth).toBe("2012-06-01");
        expect(created?.adultAttestedAt).toBeNull();
        expect(created?.adultAttestedByPersonId).toBeNull();
      });

      it("still asks for the date on a course with a minimum age, 18-or-older or not", async () => {
        const { db, shop, open } = await seededContext();
        const { night, shared } = await heldSeat(db, shop.id, open.id);
        await ageGate(db, shop.id, night.id, 12);
        const staffer = await counterStaffer(db, shop.id);
        expect(
          await splitBookingIdentity(db, {
            shopId: shop.id,
            bookingId: shared.bookingId,
            actorPersonId: staffer.id,
            fullName: "Ben Quinn",
            adultAttested: true,
          }),
        ).toEqual({ ok: false, reason: "date_of_birth_required" });
        expect(await identityFlag(db, shared.bookingId)).not.toBeNull();
      });

      it("files the date on the new record, so the age check reads the person who is here", async () => {
        const { db, shop, open } = await seededContext();
        const { night, shared } = await heldSeat(db, shop.id, open.id);
        await ageGate(db, shop.id, night.id, 99);
        const staffer = await counterStaffer(db, shop.id);
        const result = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          dateOfBirth: "2014-03-02",
        });
        if (!result.ok) throw new Error(`split refused: ${result.reason}`);
        const [created] = await db
          .select()
          .from(peopleWithRemoved)
          .where(eq(peopleWithRemoved.id, result.personId));
        expect(created?.dateOfBirth).toBe("2014-03-02");
        const readiness = await readinessModule.getBookingReadiness(db, shop.id, shared.bookingId);
        expect(readiness?.blockers.map((b) => b.code)).toContain("under_minimum_age");
      });

      it("refuses a date of birth that cannot be one", async () => {
        const { db, shop, open } = await seededContext();
        const { shared } = await heldSeat(db, shop.id, open.id);
        const staffer = await counterStaffer(db, shop.id);
        const input = {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
        };
        for (const dateOfBirth of ["2999-01-01", "1850-01-01", "2014-02-30", "next week"]) {
          expect(await splitBookingIdentity(db, { ...input, dateOfBirth })).toEqual({
            ok: false,
            reason: "date_of_birth_invalid",
          });
        }
        expect(await identityFlag(db, shared.bookingId)).not.toBeNull();
      });

      it("keeps an email and phone the staffer typed, and works with neither", async () => {
        const { db, shop, open } = await seededContext();
        const { shared } = await heldSeat(db, shop.id, open.id);
        const staffer = await counterStaffer(db, shop.id);
        const result = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
          email: "  Ben.Quinn@Example.com ",
          phone: "+1 305 555 0188",
        });
        if (!result.ok) throw new Error(`split refused: ${result.reason}`);
        const [created] = await db
          .select()
          .from(peopleWithRemoved)
          .where(eq(peopleWithRemoved.id, result.personId));
        expect(created?.email).toBe("ben.quinn@example.com");
        expect(created?.phone).toBeTruthy();
        expect(created?.dateOfBirth).toBeNull();
      });

      it("refuses an address another diver already holds, the shared inbox above all", async () => {
        const { db, shop, open } = await seededContext();
        const { nora, shared } = await heldSeat(db, shop.id, open.id);
        const staffer = await counterStaffer(db, shop.id);
        const before = await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved);
        expect(
          await splitBookingIdentity(db, {
            shopId: shop.id,
            bookingId: shared.bookingId,
            actorPersonId: staffer.id,
            fullName: "Ben Quinn",
            adultAttested: true,
            email: "NORA@example.com",
          }),
        ).toEqual({ ok: false, reason: "email_in_use" });
        // Nora's address stays hers, the seat stays held, nobody new exists.
        const [match] = await db
          .select()
          .from(peopleWithRemoved)
          .where(eq(peopleWithRemoved.id, nora));
        expect(match?.email).toBe("nora@example.com");
        expect(await identityFlag(db, shared.bookingId)).not.toBeNull();
        expect(await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved)).toHaveLength(
          before.length,
        );
      });
    });

    /**
     * **One person who booked several dives with somebody else's email is one
     * record**. Each held seat used to need its own split, and
     * each split made its own duplicate.
     */
    describe("splitting every held seat booked under the same name", () => {
      async function secondHeldSeat(db: AppDb, shopId: string, fullName: string) {
        const all = await upcomingTripsWithCounts(db, shopId);
        const other = all.find(
          (t) => !t.title.startsWith("Night Dive") && t.booked < t.sellableCapacity,
        );
        if (!other) throw new Error("expected another seeded trip");
        const [nora] = await db
          .select({ id: peopleWithRemoved.id })
          .from(peopleWithRemoved)
          .where(
            and(
              eq(peopleWithRemoved.shopId, shopId),
              eq(peopleWithRemoved.email, "nora@example.com"),
            ),
          );
        if (!nora) throw new Error("expected Nora on file");
        const seat = await createBooking(db, {
          actor: "staff",
          shopId,
          tripId: other.id,
          personId: nora.id,
          fromNameMatch: { typedName: fullName },
        });
        if (!seat.ok) throw new Error("second held-seat booking failed");
        return { trip: other, seat };
      }

      it("moves every held seat with that name onto one new record", async () => {
        const { db, shop, open } = await seededContext();
        const { night, nora, shared } = await heldSeat(db, shop.id, open.id);
        const { trip: other, seat } = await secondHeldSeat(db, shop.id, "ben quinn");
        expect(seat.personId).toBe(nora);
        const staffer = await counterStaffer(db, shop.id);
        // What the form offers to move along with each seat, named by departure.
        const offered = await sameNameHeldSeats(db, shop.id, [
          { bookingId: shared.bookingId, personId: nora, tripId: night.id, bookedAs: "Ben Quinn" },
          { bookingId: seat.bookingId, personId: nora, tripId: other.id, bookedAs: "ben quinn" },
        ]);
        expect(offered.get(shared.bookingId)).toEqual([
          expect.objectContaining({
            bookingId: seat.bookingId,
            tripId: other.id,
            tripTitle: other.title,
            asksDateOfBirth: false,
          }),
        ]);
        expect(offered.get(seat.bookingId)?.map((row) => row.bookingId)).toEqual([
          shared.bookingId,
        ]);

        const result = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
          sameNameSeatIds: [seat.bookingId],
        });
        if (!result.ok) throw new Error(`split refused: ${result.reason}`);
        expect(result.seats).toBe(2);
        // Both are owed a release now; the action sends each (security review).
        expect(result.seatIds).toEqual([shared.bookingId, seat.bookingId]);
        const moved = await db
          .select({ personId: bookings.personId, held: bookings.identityUnconfirmedAt })
          .from(bookings)
          .where(eq(bookings.personId, result.personId));
        expect(moved).toHaveLength(2);
        expect(moved.every((row) => row.held === null)).toBe(true);
        // Each departure's trail says what happened to its own roster.
        for (const tripId of [night.id, other.id]) {
          const trail = await listTripActivity(db, shop.id, tripId);
          expect(trail.map((e) => e.code)).toContain("identity_split");
        }
      });

      it("moves only the one seat unless asked, and never a seat booked under another name", async () => {
        const { db, shop, open } = await seededContext();
        const { nora, shared } = await heldSeat(db, shop.id, open.id);
        const { seat: sameName } = await secondHeldSeat(db, shop.id, "Ben Quinn");
        const staffer = await counterStaffer(db, shop.id);

        const one = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
        });
        if (!one.ok) throw new Error(`split refused: ${one.reason}`);
        expect(one.seats).toBe(1);
        const [stillHeld] = await db
          .select()
          .from(bookings)
          .where(eq(bookings.id, sameName.bookingId));
        expect(stillHeld?.personId).toBe(nora);
        expect(stillHeld?.identityUnconfirmedAt).not.toBeNull();
      });

      it("refuses the lot when any seat moving has an unanswered medical referral", async () => {
        const { db, shop, open } = await seededContext();
        const { nora, shared } = await heldSeat(db, shop.id, open.id);
        const { seat } = await secondHeldSeat(db, shop.id, "Ben Quinn");
        await releaseBehindHold(db, { shopId: shop.id, bookingId: seat.bookingId });
        await db
          .update(waiverRecords)
          .set({ status: "medical_review", medicalReviewRequired: true, ...diverSignatureFields() })
          .where(eq(waiverRecords.bookingId, seat.bookingId));
        const staffer = await counterStaffer(db, shop.id);

        expect(
          await splitBookingIdentity(db, {
            shopId: shop.id,
            bookingId: shared.bookingId,
            actorPersonId: staffer.id,
            fullName: "Ben Quinn",
            adultAttested: true,
            sameNameSeatIds: [seat.bookingId],
          }),
        ).toEqual({ ok: false, reason: "medical_hold" });
        const seats = await db.select().from(bookings).where(eq(bookings.personId, nora));
        expect(seats.map((row) => row.id)).toEqual(
          expect.arrayContaining([shared.bookingId, seat.bookingId]),
        );
      });

      /**
       * **Never two seats on one departure in one person**. Two held seats on one boat booked under
       * one name are two
       * people standing on the dock, whatever the booking form was told, and
       * merging them would put one name on the manifest for two divers.
       */
      it("never puts a held seat on the same departure onto the new record, whatever the form posts", async () => {
        const { db, shop, open } = await seededContext();
        const { night, nora, shared } = await heldSeat(db, shop.id, open.id);
        // A second "Ben Quinn" on the same boat, guessed onto another diver.
        const [omar] = await db
          .insert(peopleWithRemoved)
          .values({ shopId: shop.id, fullName: "Omar Quinn", email: "quinns@example.com" })
          .returning();
        if (!omar) throw new Error("person setup failed");
        const twin = await createBooking(db, {
          actor: "staff",
          shopId: shop.id,
          tripId: night.id,
          personId: omar.id,
          fromNameMatch: { typedName: "Ben Quinn" },
        });
        if (!twin.ok) throw new Error("second same-name booking failed");
        expect(await identityFlag(db, twin.bookingId)).not.toBeNull();
        const staffer = await counterStaffer(db, shop.id);

        // Nothing on the same departure is offered.
        const offered = await sameNameHeldSeats(db, shop.id, [
          { bookingId: shared.bookingId, personId: nora, tripId: night.id, bookedAs: "Ben Quinn" },
        ]);
        expect(offered.get(shared.bookingId)).toBeUndefined();

        // And nothing on it moves when a crafted form names it.
        const result = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
          sameNameSeatIds: [twin.bookingId],
        });
        if (!result.ok) throw new Error(`split refused: ${result.reason}`);
        expect(result.seats).toBe(1);
        const onNight = await db
          .select({ personId: bookings.personId })
          .from(bookings)
          .where(and(eq(bookings.tripId, night.id), eq(bookings.personId, result.personId)));
        expect(onNight).toHaveLength(1);
        const [twinAfter] = await db.select().from(bookings).where(eq(bookings.id, twin.bookingId));
        expect(twinAfter?.personId).toBe(omar.id);
        expect(twinAfter?.identityUnconfirmedAt).not.toBeNull();
      });

      it("offers nothing on the seat's own departure, nor on one carrying two candidates", () => {
        const seat = (bookingId: string, tripId: string) => ({ bookingId, tripId });
        expect(
          movableSameNameSeats("boat-a", [
            seat("same-boat", "boat-a"),
            seat("twin-1", "boat-b"),
            seat("twin-2", "boat-b"),
            seat("alone", "boat-c"),
          ]).map((row) => row.bookingId),
        ).toEqual(["alone"]);
      });

      it("leaves the staff notes with the matched person", async () => {
        const { db, shop, open } = await seededContext();
        const { nora, shared } = await heldSeat(db, shop.id, open.id);
        const staffer = await counterStaffer(db, shop.id);
        const [note] = await db
          .insert(internalNotes)
          .values({
            shopId: shop.id,
            personId: nora,
            bookingId: shared.bookingId,
            createdByPersonId: staffer.id,
            body: "Asked about the wreck penetration",
          })
          .returning();
        if (!note) throw new Error("note setup failed");
        const result = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
        });
        if (!result.ok) throw new Error(`split refused: ${result.reason}`);
        const [after] = await db.select().from(internalNotes).where(eq(internalNotes.id, note.id));
        expect(after?.personId).toBe(nora);
      });

      it("clears how the moved link last reached the matched diver", async () => {
        const { db, shop, open } = await seededContext();
        const { shared } = await heldSeat(db, shop.id, open.id);
        const staffer = await counterStaffer(db, shop.id);
        await releaseBehindHold(db, { shopId: shop.id, bookingId: shared.bookingId });
        await db
          .update(waiverRecords)
          .set({
            deliveryError: "Mailbox full",
            deliveryProviderMessageId: "ses-123",
            deliveryProviderStatus: "bounced",
            deliveryProviderStatusAt: nowDate(),
          })
          .where(eq(waiverRecords.bookingId, shared.bookingId));
        const result = await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
        });
        if (!result.ok) throw new Error(`split refused: ${result.reason}`);
        const moved = await db
          .select()
          .from(waiverRecords)
          .where(eq(waiverRecords.personId, result.personId));
        expect(moved.length).toBeGreaterThan(0);
        for (const release of moved) {
          expect(release.deliveryError).toBeNull();
          expect(release.deliveryProviderMessageId).toBeNull();
          expect(release.deliveryProviderStatus).toBeNull();
          expect(release.deliveryProviderStatusAt).toBeNull();
        }
      });
    });

    it("refuses a canceled seat: there is nobody to give a record to", async () => {
      const { db, shop, open } = await seededContext();
      const { shared } = await heldSeat(db, shop.id, open.id);
      const staffer = await counterStaffer(db, shop.id);
      await db
        .update(bookings)
        .set({ status: "cancelled" })
        .where(eq(bookings.id, shared.bookingId));
      expect(
        await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
        }),
      ).toEqual({ ok: false, reason: "not_held" });
    });
  });
});
