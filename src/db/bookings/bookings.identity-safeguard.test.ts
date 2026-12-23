import { and, eq, isNotNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import * as readinessModule from "@/db/boarding/readiness";
import type { AppDb } from "@/db/client";
import { listTripActivity, pagedDiverActivity } from "@/db/platform/operations";
import { bookings, cards, peopleWithRemoved, personRoles, waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { issueWaiverRequest } from "@/db/waivers/waivers";
import { createDiver } from "@/features/people/divers/store";
import { nowDate } from "@/lib/time/clock";
import {
  computeWaiverIntegrityHash,
  verifyWaiverIntegrity,
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";
import { fileScopedShopContext } from "@/test/db";
import { draftsOf, halfTypedDrafts } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { diverSignatureFields } from "@/test/waiver-signature";
import * as bookingCapabilitiesModule from "./booking-capabilities";
import { confirmBookingIdentity, createBooking, splitBookingIdentity } from "./bookings";
import { bookVisitor, seededContextFor, visitor } from "./bookings.test-support";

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

  /** Whoever is behind the counter — the name the trail has to end up carrying. */
  async function counterStaffer(db: AppDb, shopId: string) {
    const [staffer] = await listStaff(db, shopId);
    if (!staffer) throw new Error("expected seeded staff");
    return staffer.person;
  }

  it("does not flag a brand-new walk-in or a same-human re-book", async () => {
    const { db, shop, open } = await seededContext();
    const night = await nightTrip(db, shop.id);
    const first = await bookVisitor(db, shop.id, open.id);
    if (!first.ok) throw new Error("setup booking failed");
    expect(await identityFlag(db, first.bookingId)).toBeNull();

    // Same person, different case and a middle initial, on another trip.
    const second = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: night.id,
      fullName: "Nora Q. Quinn",
      email: "NORA@example.com",
    });
    if (!second.ok) throw new Error("same-human re-book failed");
    expect(await identityFlag(db, second.bookingId)).toBeNull();
  });

  /**
   * **A different name on an address the shop already holds is another diver**
   * (a spouse or a family on one inbox is not held off the
   * boat). The seat gets its own record under the typed name, holding no
   * address, since the address stays with the record that owns it; nothing of
   * the matched diver's travels and nothing waits on the desk.
   */
  it("gives a different name on a known address its own record, held for nobody", async () => {
    const { db, shop, open } = await seededContext();
    const night = await nightTrip(db, shop.id);
    const first = await bookVisitor(db, shop.id, open.id);
    if (!first.ok) throw new Error("setup booking failed");

    for (const actor of ["public", "staff"] as const) {
      const trip = actor === "public" ? night : open;
      const shared = await createBooking(db, {
        actor,
        shopId: shop.id,
        tripId: trip.id,
        fullName: actor === "public" ? "  Ben Quinn " : "Ada Quinn",
        email: "NORA@example.com",
      });
      if (!shared.ok) throw new Error(`${actor} shared-inbox booking failed: ${shared.reason}`);
      expect(shared.personId).not.toBe(first.personId);
      expect(shared.identityUnconfirmed).toBe(false);

      const [seat] = await db.select().from(bookings).where(eq(bookings.id, shared.bookingId));
      expect(seat?.identityUnconfirmedAt).toBeNull();
      expect(seat?.deliveryEmail).toBe("nora@example.com");
      const [own] = await db
        .select()
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.id, shared.personId));
      expect(own?.fullName).toBe(actor === "public" ? "Ben Quinn" : "Ada Quinn");
      expect(own?.email).toBeNull();
      expect(own?.createdByBookingId).toBe(shared.bookingId);

      const readiness = await readinessModule.getBookingReadiness(db, shop.id, shared.bookingId);
      expect(readiness?.blockers.map((b) => b.code)).not.toContain("identity_unconfirmed");
    }

    // Nora keeps her address, her record and her seat.
    const [nora] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, first.personId));
    expect(nora?.email).toBe("nora@example.com");
    expect(nora?.fullName).toBe("Nora Quinn");
  });

  it("never stores a booked-as name on a booking that was not flagged", async () => {
    const { db, shop, open } = await seededContext();
    const first = await bookVisitor(db, shop.id, open.id);
    if (!first.ok) throw new Error("setup booking failed");
    const [row] = await db.select().from(bookings).where(eq(bookings.id, first.bookingId));
    expect(row?.identityBookedAs).toBeNull();
  });

  describe("splitBookingIdentity (not the same person)", () => {
    /**
     * A release on a held seat. `issueWaiverRequest` refuses a held seat now,
     * so the fixture lifts the hold for the issue and puts it
     * back: the split still has to handle a seat that carries one.
     */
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

    /** A seat the counter took off the name prompt for Nora, typed "Ben Quinn". */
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

    it("moves the seat onto a new diver with no email, clears the flag, and leaves the match alone", async () => {
      const { db, shop, open } = await seededContext();
      const { night, nora, shared } = await heldSeat(db, shop.id, open.id);
      expect(shared.personId).toBe(nora);
      const staffer = await counterStaffer(db, shop.id);

      const result = await splitBookingIdentity(db, {
        shopId: shop.id,
        bookingId: shared.bookingId,
        actorPersonId: staffer.id,
        fullName: " Ben Quinn ",
        adultAttested: true,
      });
      if (!result.ok) throw new Error(`split refused: ${result.reason}`);
      expect(result.personId).not.toBe(nora);
      expect(result.tripId).toBe(night.id);

      const [seat] = await db.select().from(bookings).where(eq(bookings.id, shared.bookingId));
      expect(seat?.personId).toBe(result.personId);
      expect(seat?.identityUnconfirmedAt).toBeNull();
      expect(seat?.identityBookedAs).toBeNull();

      const [created] = await db
        .select()
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.id, result.personId));
      expect(created?.fullName).toBe("Ben Quinn");
      expect(created?.email).toBeNull();
      expect(created?.shopId).toBe(shop.id);
      const roles = await db
        .select()
        .from(personRoles)
        .where(eq(personRoles.personId, result.personId));
      expect(roles.map((r) => r.role)).toEqual(["diver"]);

      // Nora keeps her email and her own booking.
      const [match] = await db
        .select()
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.id, nora));
      expect(match?.email).toBe("nora@example.com");
      const noraSeats = await db.select().from(bookings).where(eq(bookings.personId, nora));
      expect(noraSeats.map((b) => b.id)).not.toContain(shared.bookingId);

      // The split seat now blocks on what the new diver has not given, never on identity.
      const readiness = await readinessModule.getBookingReadiness(db, shop.id, shared.bookingId);
      expect(readiness?.blockers.map((b) => b.code)).not.toContain("identity_unconfirmed");

      const trail = await listTripActivity(db, shop.id, night.id);
      expect(trail.map((e) => e.code)).toContain("identity_split");
      const noraTrail = await pagedDiverActivity(db, shop.id, nora, { page: 1 });
      expect(noraTrail.rows.map((e) => e.code)).toContain("identity_split_off");
    });

    it("refuses a seat that is not held, a blank name, and another shop's booking", async () => {
      const { db, shop, open } = await seededContext();
      const { shared } = await heldSeat(db, shop.id, open.id);
      const staffer = await counterStaffer(db, shop.id);
      const input = { shopId: shop.id, bookingId: shared.bookingId, actorPersonId: staffer.id };

      expect(await splitBookingIdentity(db, { ...input, fullName: "   " })).toEqual({
        ok: false,
        reason: "name_required",
      });
      // Tenant scope: the same booking id under any other shop is not held.
      expect(
        await splitBookingIdentity(db, {
          ...input,
          shopId: crypto.randomUUID(),
          fullName: "Ben Quinn",
          adultAttested: true,
        }),
      ).toEqual({ ok: false, reason: "not_held" });

      await confirmBookingIdentity(db, input);
      const before = await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved);
      expect(await splitBookingIdentity(db, { ...input, fullName: "Ben Quinn" })).toEqual({
        ok: false,
        reason: "not_held",
      });
      // A refusal writes no orphan person.
      expect(await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved)).toHaveLength(
        before.length,
      );
    });

    // The split seat boards on nothing of the matched diver's: it is blocked,
    // and on its own missing release.
    it("leaves the split seat blocked on its own release", async () => {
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
      expect(result.ok).toBe(true);
      const readiness = await readinessModule.getBookingReadiness(db, shop.id, shared.bookingId);
      expect(readiness?.status).toBe("blocked");
      expect(readiness?.blockers.some((b) => b.code.startsWith("waiver_"))).toBe(true);
    });

    it("kills every link minted over the seat: bearer tokens and its release", async () => {
      const { db, shop, open } = await seededContext();
      const { shared } = await heldSeat(db, shop.id, open.id);
      const staffer = await counterStaffer(db, shop.id);
      const ready = await bookingCapabilitiesModule.issueBookingCapability(db, {
        shopId: shop.id,
        bookingId: shared.bookingId,
        purpose: "readiness",
      });
      if (!ready) throw new Error("readiness capability setup failed");
      const issued = await releaseBehindHold(db, { shopId: shop.id, bookingId: shared.bookingId });
      expect(issued.ok).toBe(true);

      const result = await splitBookingIdentity(db, {
        shopId: shop.id,
        bookingId: shared.bookingId,
        actorPersonId: staffer.id,
        fullName: "Ben Quinn",
        adultAttested: true,
      });
      expect(result.ok).toBe(true);
      // The link went to the matched diver's inbox, and the seat is no longer theirs.
      expect(
        await bookingCapabilitiesModule.verifyBookingCapability(db, {
          token: ready.token,
          purpose: "readiness",
        }),
      ).toBeNull();
      const releases = await db
        .select({
          supersededAt: waiverRecords.supersededAt,
        })
        .from(waiverRecords)
        .where(eq(waiverRecords.bookingId, shared.bookingId));
      expect(releases.length).toBeGreaterThan(0);
      for (const release of releases) {
        expect(release.supersededAt).not.toBeNull();
      }
    });

    it("refuses a seat with an unanswered medical referral, which a split would lift", async () => {
      const { db, shop, open } = await seededContext();
      const { shared } = await heldSeat(db, shop.id, open.id);
      const staffer = await counterStaffer(db, shop.id);
      await releaseBehindHold(db, { shopId: shop.id, bookingId: shared.bookingId });
      const [release] = await db
        .select({ id: waiverRecords.id })
        .from(waiverRecords)
        .where(eq(waiverRecords.bookingId, shared.bookingId))
        .limit(1);
      if (!release) throw new Error("expected the seat to carry a release");
      await db
        .update(waiverRecords)
        .set({ status: "medical_review", medicalReviewRequired: true, ...diverSignatureFields() })
        .where(eq(waiverRecords.id, release.id));

      expect(
        await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
        }),
      ).toEqual({ ok: false, reason: "medical_hold" });
      const [still] = await db
        .select({ supersededAt: waiverRecords.supersededAt })
        .from(waiverRecords)
        .where(eq(waiverRecords.id, release.id));
      expect(still?.supersededAt).toBeNull();
    });

    it("refuses a seat whose physician did not clear the diver, which is still a hold", async () => {
      const { db, shop, open } = await seededContext();
      const { shared } = await heldSeat(db, shop.id, open.id);
      const staffer = await counterStaffer(db, shop.id);
      await releaseBehindHold(db, { shopId: shop.id, bookingId: shared.bookingId });
      await db
        .update(waiverRecords)
        .set({
          status: "medical_review",
          medicalReviewRequired: true,
          ...diverSignatureFields(),
          medicalClearanceDeclinedAt: nowDate(),
          medicalClearanceDeclinedByPersonId: staffer.id,
          medicalClearanceEvaluatedOn: "2026-07-18",
          medicalClearancePhysicianName: "Dr. Imani Okafor",
        })
        .where(eq(waiverRecords.bookingId, shared.bookingId));

      expect(
        await splitBookingIdentity(db, {
          shopId: shop.id,
          bookingId: shared.bookingId,
          actorPersonId: staffer.id,
          fullName: "Ben Quinn",
          adultAttested: true,
        }),
      ).toEqual({ ok: false, reason: "medical_hold" });
    });

    // `completeWaiver` only accepts
    // the record's diver's own name, so a signed release on a held seat names
    // the matched diver and stays theirs; unsigned links follow the seat.
    it("keeps a signed release with the matched diver it names", async () => {
      const { db, shop, open } = await seededContext();
      const { nora, shared } = await heldSeat(db, shop.id, open.id);
      const staffer = await counterStaffer(db, shop.id);
      await releaseBehindHold(db, { shopId: shop.id, bookingId: shared.bookingId });
      const [release] = await db
        .select()
        .from(waiverRecords)
        .where(eq(waiverRecords.bookingId, shared.bookingId))
        .limit(1);
      if (!release) throw new Error("expected the seat to carry a release");
      const signedAt = nowDate();
      const signed = {
        ...release,
        status: "completed" as const,
        signedName: "Nora Quinn",
        signatureMethod: "typed_consent",
        consentedAt: signedAt,
        signedAt,
        completedAt: signedAt,
      };
      await db
        .update(waiverRecords)
        .set({
          status: signed.status,
          signedName: signed.signedName,
          signatureMethod: signed.signatureMethod,
          consentedAt: signedAt,
          signedAt,
          completedAt: signedAt,
          integrityHash: computeWaiverIntegrityHash(signed),
          integrityVersion: WAIVER_INTEGRITY_VERSION_SIGNED,
        })
        .where(eq(waiverRecords.id, release.id));

      const result = await splitBookingIdentity(db, {
        shopId: shop.id,
        bookingId: shared.bookingId,
        actorPersonId: staffer.id,
        fullName: "Ben Quinn",
        adultAttested: true,
      });
      if (!result.ok) throw new Error(`split refused: ${result.reason}`);

      const [kept] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, release.id));
      if (!kept) throw new Error("release vanished");
      expect(kept.personId).toBe(nora);
      expect(kept.movedFromPersonId).toBeNull();
      expect(verifyWaiverIntegrity(kept)).toBe("valid");
      // It names somebody other than the seat's diver, so it covers nothing here.
      expect(kept.supersededAt).not.toBeNull();
      const readiness = await readinessModule.getBookingReadiness(db, shop.id, shared.bookingId);
      expect(readiness?.blockers.some((b) => b.code.startsWith("waiver_"))).toBe(true);
    });

    it("takes an unsigned link with the seat and clears what somebody half-typed on it", async () => {
      const { db, shop, open } = await seededContext();
      const { nora, shared } = await heldSeat(db, shop.id, open.id);
      const staffer = await counterStaffer(db, shop.id);
      await releaseBehindHold(db, { shopId: shop.id, bookingId: shared.bookingId });
      const drafted = await halfTypedDrafts(db, shared.bookingId);
      expect(drafted.length).toBeGreaterThan(0);

      const result = await splitBookingIdentity(db, {
        shopId: shop.id,
        bookingId: shared.bookingId,
        actorPersonId: staffer.id,
        fullName: "Ben Quinn",
        adultAttested: true,
      });
      if (!result.ok) throw new Error(`split refused: ${result.reason}`);

      const releases = await db
        .select()
        .from(waiverRecords)
        .where(eq(waiverRecords.bookingId, shared.bookingId));
      expect(releases.length).toBeGreaterThan(0);
      for (const release of releases) {
        expect(release.personId).toBe(result.personId);
        expect(release.movedFromPersonId).toBe(nora);
        expect(release.movedByPersonId).toBe(staffer.id);
        expect(await draftsOf(db, release.id)).toEqual([]);
        expect(verifyWaiverIntegrity(release)).toBe("unsealed");
      }
    });
  });

  it("does not flag a returning diver a staffer went looking for and picked", async () => {
    // The case that keeps "enter once, reuse everywhere" free. A staffer who
    // searched the roster and tapped a name got the person they meant, and the
    // seat costs them no extra tap — which is what makes the flagged case below
    // mean something rather than being the default.
    const { db, shop, open } = await seededContext();
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Priya Sharma",
      email: "priya-h13@example.com",
    });
    if (!diver) throw new Error("diver setup failed");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: diver.id,
    });
    if (!outcome.ok) throw new Error("existing-diver booking failed");
    expect(await identityFlag(db, outcome.bookingId)).toBeNull();
  });

  /**
   * **A tap on the counter's name prompt is a guess when the spelling
   * disagrees**. Its candidates come from a `similarity() > 0.4`
   * trigram match on a typed name, so it fires on genuinely different people; a
   * seat taken off it must not inherit the matched diver's certifications,
   * waiver coverage and rental fit on the strength of a near spelling.
   */
  it("flags a seat taken off the counter's name-match prompt, and blocks it at the rail", async () => {
    const { db, shop, open } = await seededContext();
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Nadia Ruiz",
      email: "nadia-1556@example.com",
    });
    if (!diver) throw new Error("diver setup failed");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: diver.id,
      fromNameMatch: { typedName: "Nadia Ruis" },
    });
    if (!outcome.ok) throw new Error("name-match booking failed");
    expect(await identityFlag(db, outcome.bookingId)).not.toBeNull();
    const [held] = await db.select().from(bookings).where(eq(bookings.id, outcome.bookingId));
    expect(held?.identityBookedAs).toBe("Nadia Ruis");

    const readiness = await readinessModule.getBookingReadiness(db, shop.id, outcome.bookingId);
    expect(readiness?.status).toBe("blocked");
    expect(readiness?.blockers).toContainEqual(
      expect.objectContaining({ code: "identity_unconfirmed" }),
    );

    // One tap at the roster clears it, same as any held seat.
    const staffer = await counterStaffer(db, shop.id);
    expect(
      await confirmBookingIdentity(db, {
        shopId: shop.id,
        bookingId: outcome.bookingId,
        actorPersonId: staffer.id,
      }),
    ).toBe(true);
    expect(await identityFlag(db, outcome.bookingId)).toBeNull();
  });

  /**
   * **The prompt is not the flag** (`dive-domain-expert`, the RFH-07 layer).
   * `findSimilarDivers` lists exact matches beside the trigram guesses, so a
   * regular whose name the desk spells right is on the prompt every single
   * morning. Flagging that seat put a blocker on the ordinary case, and a
   * blocker a shop clears twenty times before lunch is one it stops reading —
   * which is the credibility H-20260724-one-person-per-email's blocker exists to spend elsewhere.
   */
  it("does not flag a tap on a candidate whose name is the one that was typed", async () => {
    const { db, shop, open } = await seededContext();
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Nadia Karim",
      email: "nadia-karim@example.com",
    });
    if (!diver) throw new Error("diver setup failed");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: diver.id,
      // What the staffer typed, spelled the way the record is — `personNamesMatch`
      // is the same test the by-email path uses, so case and accents are noise.
      fromNameMatch: { typedName: "nadia karim" },
    });
    if (!outcome.ok) throw new Error("name-match booking failed");
    expect(await identityFlag(db, outcome.bookingId)).toBeNull();

    const readiness = await readinessModule.getBookingReadiness(db, shop.id, outcome.bookingId);
    expect(readiness?.blockers ?? []).not.toContainEqual(
      expect.objectContaining({ code: "identity_unconfirmed" }),
    );
  });

  /**
   * **The one "which John Smith" a matching spelling does not settle.** Two
   * divers on file under the same name means the prompt offered both, and the
   * tap was a coin flip however well the spelling agrees — so this seat is the
   * exception that keeps the exact-match case above honest.
   */
  it("flags an exact-name tap when a second diver in the shop answers to that name", async () => {
    const { db, shop, open } = await seededContext();
    const first = await createDiver(db, {
      shopId: shop.id,
      fullName: "John Smith",
      email: "john-smith-1@example.com",
    });
    const second = await createDiver(db, {
      shopId: shop.id,
      fullName: "John Smith",
      email: "john-smith-2@example.com",
    });
    if (!first || !second) throw new Error("namesake setup failed");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: first.id,
      fromNameMatch: { typedName: "John Smith" },
    });
    if (!outcome.ok) throw new Error("namesake booking failed");
    expect(await identityFlag(db, outcome.bookingId)).not.toBeNull();
  });

  /**
   * **The tap leaves a trail, and it names the staffer** (`security-reviewer`,
   * the RFH-07 layer). Clearing this flag hands a stranger the matched diver's
   * live signed release — `issueWaiverOnJoin` asks for no new one — plus their
   * cards and any prepaid dives, and every staff role can make the tap. That is
   * the trade `src/lib/accounts/authz.ts` states for the most sensitive read in the
   * product: what makes it safe is the trail, not the role list. So a
   * confirmation that wrote no history would be the role list alone.
   *
   * Both lines are checked, because they answer different questions: the
   * departure's trail is what the crew reads that day, and the matched person's
   * record is where a shop looks months later — a trip-scoped row carries no
   * booking and no subject, so it never reaches that second surface.
   */
  it("records who cleared the flag, on the departure and on the matched diver's record", async () => {
    const { db, shop, open } = await seededContext();
    const night = await nightTrip(db, shop.id);
    const first = await bookVisitor(db, shop.id, open.id);
    if (!first.ok) throw new Error("setup booking failed");
    const shared = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: night.id,
      personId: first.personId,
      fromNameMatch: { typedName: "Ben Quinn" },
    });
    if (!shared.ok) throw new Error("name-match booking failed");
    const staffer = await counterStaffer(db, shop.id);

    expect(
      await confirmBookingIdentity(db, {
        shopId: shop.id,
        bookingId: shared.bookingId,
        actorPersonId: staffer.id,
      }),
    ).toBe(true);

    // The name on the line is the *matched* record's, which is the whole point:
    // it says whose evidence this seat was just attached to.
    expect((await listTripActivity(db, shop.id, night.id))[0]).toMatchObject({
      code: "identity_confirmed",
      params: { actor: staffer.fullName, diver: visitor.fullName },
    });

    const record = await pagedDiverActivity(db, shop.id, shared.personId);
    expect(
      record.rows.some(
        (row) => row.code === "identity_confirmed" && row.params.actor === staffer.fullName,
      ),
    ).toBe(true);
  });

  it("writes no certification claim under a name-match seat", async () => {
    // Pins `persistDeclaration`'s early return through the new door: a claim
    // made while the shop is not sure whose record this is would be a
    // statement about somebody who never made it.
    const { db, shop, open } = await seededContext();
    const selfDeclaredFor = async (personId: string) =>
      db
        .select({ id: cards.id })
        .from(cards)
        .where(
          // A claim of any kind: none may be written under someone else's name.
          and(
            eq(cards.shopId, shop.id),
            eq(cards.personId, personId),
            isNotNull(cards.selfDeclaredAt),
          ),
        );

    const guessed = await createDiver(db, {
      shopId: shop.id,
      fullName: "Nadia Ruiz",
      email: "nadia-declared@example.com",
    });
    if (!guessed) throw new Error("diver setup failed");
    const flagged = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: guessed.id,
      fromNameMatch: { typedName: "Nadia Ruis" },
      declared: { level: "rescue" },
    });
    if (!flagged.ok) throw new Error("name-match booking failed");
    expect(await selfDeclaredFor(guessed.id)).toEqual([]);

    // The same declaration on a seat nobody guessed at does land — otherwise
    // this test would pass with the whole declaration path broken.
    const picked = await createDiver(db, {
      shopId: shop.id,
      fullName: "Nadia Ruiz",
      email: "nadia-picked@example.com",
    });
    if (!picked) throw new Error("diver setup failed");
    const plain = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      personId: picked.id,
      declared: { level: "rescue" },
    });
    if (!plain.ok) throw new Error("picked-diver booking failed");
    expect(await selfDeclaredFor(picked.id)).toHaveLength(1);
  });
});
