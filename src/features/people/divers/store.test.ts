import { and, eq, isNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  clearNoCertificationDeclaration,
  recordSelfDeclaredCards,
} from "@/db/certifications/self-declared-cards";
import type { AppDb } from "@/db/client";
import { recordRentalFit } from "@/db/gear/rental-fit";
import { bookings, peopleWithRemoved, tripReviews } from "@/db/schema/index";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { anonymizeDiver } from "@/features/records/anonymize";
import {
  rentalFitSizeText as fitSize,
  rentalFitWeightPreferenceText as fitWeight,
} from "@/lib/gear/rental-fit-text";
import { fileScopedShopContext } from "@/test/db";
import { insertShop } from "@/test/rows";
import { getDiverProfile } from "./diver-profile";
import { listDiverSummaries } from "./roster";
import {
  createDiver,
  deleteDiver,
  editDiver,
  findLiveDiverIdByEmail,
  findSimilarDivers,
  restoreDiver,
} from "./store";
import { saved, standingSeatEvidence } from "./store.test-support";

/**
 * File-scoped database: one PGlite for the whole file, and a
 * transaction per test that is rolled back afterwards. The roster is a read
 * surface — thirty tests that seat, search, page and filter, each reading back
 * what it just wrote — so nothing here needs its rows committed.
 */
const ctx = fileScopedShopContext();

describe("person-first diver records", () => {
  it("uses contact information as the temporary name for contact-first intake", async () => {
    const { db, shop } = ctx;
    const byEmail = await createDiver(db, {
      shopId: shop.id,
      email: "contact-first@example.com",
    });
    expect(byEmail?.fullName).toBe("contact-first@example.com");

    const byPhone = await createDiver(db, {
      shopId: shop.id,
      phone: "+1 305 555 0188",
    });
    expect(byPhone?.fullName).toBe("+1 305 555 0188");
    expect(byPhone?.phone).toBe("+13055550188");
  });

  /**
   * **The email finds the person it belongs to**: the lookup the
   * staff search's "Add diver" falls back on when `createDiver` refuses a second
   * row. It matches whatever case was typed, stays inside the shop, and never
   * hands back a removed person, whose email no longer names anyone here.
   */
  it("finds the live diver who owns an email, and nobody else", async () => {
    const { db, shop } = ctx;
    const owner = await createDiver(db, {
      shopId: shop.id,
      fullName: "Email Owner",
      email: "owner-2234@example.com",
    });
    expect(owner).not.toBeNull();
    expect(await findLiveDiverIdByEmail(db, shop.id, "  Owner-2234@Example.com ")).toBe(owner?.id);
    expect(await findLiveDiverIdByEmail(db, shop.id, "nobody-2234@example.com")).toBeNull();
    expect(await findLiveDiverIdByEmail(db, shop.id, "   ")).toBeNull();

    const other = await insertShop(db, {
      name: "Other Shop 2234",
      slug: "other-shop-2234",
      timezone: "UTC",
    });
    expect(await findLiveDiverIdByEmail(db, other.id, "owner-2234@example.com")).toBeNull();

    expect(await deleteDiver(db, shop.id, owner?.id ?? "")).toBe(true);
    expect(await findLiveDiverIdByEmail(db, shop.id, "owner-2234@example.com")).toBeNull();
  });

  /**
   * **A stored phone is E.164**, read against the shop's own
   * `address_country`, so an inbound SMS or WhatsApp can find the record it
   * belongs to by equality rather than by a suffix rule that only described
   * North America. The odd shapes matter more than the ordinary one: nothing a
   * staffer types may be dropped or half-rewritten on its way into the column,
   * because the number is how the shop reaches that diver.
   */
  it("stores a typed phone number in E.164, against the shop's country", async () => {
    const { db, shop } = ctx;
    const local = await createDiver(db, {
      shopId: shop.id,
      fullName: "Local Lena",
      phone: "(305) 555-0301",
    });
    expect(local?.phone).toBe("+13055550301");

    // Already international: the Key Largo shop's own country is irrelevant.
    const visiting = await createDiver(db, {
      shopId: shop.id,
      fullName: "Visiting Vera",
      phone: "+34 612 345 678",
    });
    expect(visiting?.phone).toBe("+34612345678");
  });

  it("keeps a number it cannot read exactly as the staffer typed it", async () => {
    const { db, shop } = ctx;
    // Too few digits to be a number at all, in a shop that has a country.
    const short = await createDiver(db, {
      shopId: shop.id,
      fullName: "Short Sam",
      phone: "555-0110",
    });
    expect(short?.phone).toBe("555-0110");

    // A shop with no address on file has no calling code to read a bare
    // number against, and DiveDay will not guess one.
    const countryless = await insertShop(db, {
      name: "No Address Divers",
      slug: "no-address-divers",
      timezone: "UTC",
    });
    const bare = await createDiver(db, {
      shopId: countryless.id,
      fullName: "Bare Bea",
      phone: "612 345 678",
    });
    expect(bare?.phone).toBe("612 345 678");
    // An international number still normalises there: no country is needed.
    const plussed = await createDiver(db, {
      shopId: countryless.id,
      fullName: "Plussed Pau",
      phone: "+34 612 345 678",
    });
    expect(plussed?.phone).toBe("+34612345678");
  });

  it("normalizes on the way in through an edit as well as a create", async () => {
    const { db, shop } = ctx;
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Edited Eli",
      email: "edited-eli@example.com",
    });
    if (!diver) throw new Error("diver insert failed");
    const edited = saved(
      await editDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        fullName: "Edited Eli",
        phone: "305.555.0302",
      }),
    );
    expect(edited.phone).toBe("+13055550302");

    const cleared = saved(
      await editDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        fullName: "Edited Eli",
        phone: "   ",
      }),
    );
    expect(cleared.phone).toBeNull();
  });

  it("resolves the staff member who cleared a self-declared no-certification stamp", async () => {
    const { db, shop } = ctx;
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Cleared Casey",
      email: "cleared-casey@example.com",
    });
    if (!diver) throw new Error("diver insert failed");
    const [staff] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Dana Reyes")),
      )
      .limit(1);
    if (!staff) throw new Error("seed staff missing");

    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: diver.id,
      noCertification: true,
    });
    await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: diver.id,
      byPersonId: staff.id,
    });

    expect((await getDiverProfile(db, shop.id, diver.id))?.noCertificationClearedByName).toBe(
      "Dana Reyes",
    );
  });

  it("composes cards, fit, and history from one diver record", async () => {
    const { db, shop } = ctx;

    // Search explicitly rather than relying on the default (alphabetically
    // sorted, page-sized) listing — the extended roster is well past one page.
    const { divers: summaries } = await listDiverSummaries(db, shop.id, { query: "Priya Sharma" });
    const priya = summaries.find((row) => row.fullName === "Priya Sharma");
    if (!priya) throw new Error("seed diver missing");
    // The three columns below are the ones the roster row must never ship to a browser.
    expect(priya).toMatchObject({
      dateOfBirth: null,
      diveInsurance: null,
      emergencyContactName: null,
      emergencyContactPhone: null,
    });

    const profile = await recordRentalFit(db, {
      shopId: shop.id,
      personId: priya.id,
      rentsBcd: true,
      rentsRegulator: false,
      rentsWetsuit: true,
      rentsMask: false,
      rentsFins: true,
      rentsWeights: true,
      rentsDiveComputer: false,
      rentsGopro: false,
      rentsDrysuit: false,
      rentsHood: false,
      rentsGloves: false,
      rentsTorch: false,
      rentsSmb: false,
      bcdSize: fitSize.parse("M"),
      wetsuitSize: fitSize.parse("3 mm / M"),
      finSize: fitSize.parse("L"),
      weightPreference: fitWeight.parse("12 lb"),
    });
    expect(profile).toMatchObject({ bcdSize: "M", wetsuitSize: "3 mm / M" });

    const detail = await getDiverProfile(db, shop.id, priya.id);
    expect(detail?.rentalFit).toMatchObject({ bcdSize: "M", finSize: "L", rentsRegulator: false });
    expect(detail?.certifications).toHaveLength(1);
  });

  it("carries the stars a diver gave each seat they reviewed, and none on the rest", async () => {
    const { db, shop } = ctx;
    const seats = await db
      .select({ id: bookings.id, personId: bookings.personId, tripId: bookings.tripId })
      .from(bookings)
      .leftJoin(tripReviews, eq(tripReviews.bookingId, bookings.id))
      .where(and(eq(bookings.shopId, shop.id), isNull(tripReviews.id)));
    const reviewed = seats[0];
    if (!reviewed) throw new Error("seed has no unreviewed booking");
    await db.insert(tripReviews).values({
      shopId: shop.id,
      bookingId: reviewed.id,
      tripId: reviewed.tripId,
      personId: reviewed.personId,
      rating: 4,
    });

    const detail = await getDiverProfile(db, shop.id, reviewed.personId);
    const rows = detail?.bookings ?? [];
    expect(rows.find((row) => row.booking.id === reviewed.id)?.reviewRating).toBe(4);
    // One review per booking: the join never repeats a seat.
    expect(new Set(rows.map((row) => row.booking.id)).size).toBe(rows.length);
  });

  /**
   * The crew's standing word rides on each seat, so the story can never read
   * "sailed" over a diver the crew left on the dock (dive-domain review of the
   * demo layer). The rule over it is `seatSailed`; this only proves the db
   * hands it the dock and the after-dive results, superseded the way every
   * reader of the trail supersedes them.
   */
  it("carries the crew's standing dock and after-dive result on each seat", async () => {
    const { db, shop } = ctx;
    const [diver] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), ne(bookings.status, "cancelled")))
      .limit(1);
    if (!diver) throw new Error("seed has no booking");
    const before = await getDiverProfile(db, shop.id, diver.personId);
    const [ashore, pickedUp, silent] = (before?.bookings ?? []).filter(
      (row) => row.booking.status !== "cancelled",
    );
    if (!ashore || !pickedUp) throw new Error("seed diver has fewer than two live seats");
    const [crew] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!crew) throw new Error("seed shop has nobody");
    const event = standingSeatEvidence(shop.id, crew.id);
    await seedRollCallEvidence(
      db,
      [
        // Boarded, then deliberately corrected after observing that mark.
        event(ashore.booking.id, ashore.trip.id, "boarded", "departure", 0),
        event(ashore.booking.id, ashore.trip.id, "not_boarded", "departure", 1),
        event(pickedUp.booking.id, pickedUp.trip.id, "not_boarded", "departure", 0),
        event(pickedUp.booking.id, pickedUp.trip.id, "boarded", "after_dive_1", 2),
      ],
      { observesPrevious: true },
    );

    const rows = (await getDiverProfile(db, shop.id, diver.personId))?.bookings ?? [];
    const byId = (id: string) => rows.find((row) => row.booking.id === id)?.rollCall;
    expect(byId(ashore.booking.id)).toEqual({ dock: "not_boarded", afterDive: null });
    expect(byId(pickedUp.booking.id)).toEqual({ dock: "not_boarded", afterDive: "boarded" });
    if (silent) expect(byId(silent.booking.id)).toEqual({ dock: null, afterDive: null });
  });

  it("can add a returning diver before a booking and rejects staff-only records", async () => {
    const { db, shop } = ctx;

    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Returning Riley",
      email: "riley@example.com",
      phone: "+1 305 555 0199",
    });
    expect(diver).toMatchObject({ fullName: "Returning Riley", email: "riley@example.com" });
    if (!diver) throw new Error("diver insert failed");
    expect(
      await createDiver(db, {
        shopId: shop.id,
        fullName: "Duplicate Riley",
        email: "RILEY@example.com",
      }),
    ).toBeNull();

    const updated = saved(
      await editDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        fullName: "Returning Riley Updated",
        email: "riley@example.com",
        phone: "555",
        diveInsurance: "  DAN #12345  ",
      }),
    );
    expect(updated.fullName).toBe("Returning Riley Updated");
    // The dive-insurance field is trimmed and persisted; blanking it clears it.
    expect(updated.diveInsurance).toBe("DAN #12345");
    const cleared = saved(
      await editDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        fullName: "Returning Riley Updated",
        email: "riley@example.com",
        diveInsurance: "   ",
      }),
    );
    expect(cleared.diveInsurance).toBeNull();

    const staff = (await listDiverSummaries(db, shop.id)).divers.find(
      (row) => row.fullName === "Dana Reyes",
    );
    expect(staff).toBeUndefined();
  });

  // Safety-adjacent — this prints on the manifest: staff can
  // type an emergency contact straight onto the diver record, not just "ask
  // at the counter" with nowhere to record it.
  describe("editDiver emergency contact fields", () => {
    it("writes both fields, leaves them untouched when omitted, and clears them on blank", async () => {
      const { db, shop } = ctx;
      const diver = await createDiver(db, { shopId: shop.id, fullName: "Contact Casey" });
      if (!diver) throw new Error("diver insert failed");

      const withContact = saved(
        await editDiver(db, {
          shopId: shop.id,
          personId: diver.id,
          fullName: "Contact Casey",
          emergencyContactName: "  Robin Casey  ",
          emergencyContactPhone: "  +1 305 555 0177  ",
        }),
      );
      expect(withContact).toMatchObject({
        emergencyContactName: "Robin Casey",
        emergencyContactPhone: "+1 305 555 0177",
      });

      // Undefined (the field simply wasn't part of this save) leaves the
      // existing value alone — a staffer editing only the phone number must
      // never silently wipe the name.
      const untouched = saved(
        await editDiver(db, {
          shopId: shop.id,
          personId: diver.id,
          fullName: "Contact Casey",
        }),
      );
      expect(untouched).toMatchObject({
        emergencyContactName: "Robin Casey",
        emergencyContactPhone: "+1 305 555 0177",
      });

      // "" is an explicit clear — unlike the diver-facing capture on
      // /ready and /waivers (recordBookingEmergencyContact), a staffer
      // correcting a wrong entry here must be able to blank it out.
      const cleared = saved(
        await editDiver(db, {
          shopId: shop.id,
          personId: diver.id,
          fullName: "Contact Casey",
          emergencyContactName: "   ",
          emergencyContactPhone: "   ",
        }),
      );
      expect(cleared).toMatchObject({
        emergencyContactName: null,
        emergencyContactPhone: null,
      });
    });

    it("never writes an emergency contact onto another shop's diver", async () => {
      const { db, shop } = ctx;
      const otherShop = await insertShop(db, {
        name: "Other Shop",
        slug: "other-shop-divers-contact-test",
        timezone: "UTC",
      });
      const diver = await createDiver(db, { shopId: shop.id, fullName: "Cross Shop Devon" });
      if (!diver) throw new Error("diver insert failed");

      const result = await editDiver(db, {
        shopId: otherShop.id,
        personId: diver.id,
        fullName: "Cross Shop Devon",
        emergencyContactName: "Should Not Land",
        emergencyContactPhone: "+1 000 000 0000",
      });
      expect(result).toEqual({ ok: false, reason: "not_found" });

      const [row] = await db
        .select()
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.id, diver.id));
      expect(row?.emergencyContactName).toBeNull();
      expect(row?.emergencyContactPhone).toBeNull();
    });
  });

  it("soft-deletes a diver without erasing their record", async () => {
    const { db, shop } = ctx;
    const diver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Archived Alex",
      email: "alex@example.com",
    });
    if (!diver) throw new Error("diver insert failed");

    expect(await deleteDiver(db, shop.id, diver.id)).toBe(true);
    expect((await listDiverSummaries(db, shop.id)).divers.some((row) => row.id === diver.id)).toBe(
      false,
    );
    expect(await getDiverProfile(db, shop.id, diver.id)).toBeNull();
    expect(await restoreDiver(db, shop.id, diver.id)).toBe(true);
    expect((await listDiverSummaries(db, shop.id)).divers.some((row) => row.id === diver.id)).toBe(
      true,
    );
  });

  /**
   * Removal was always reversible in the data, and until this view existed it
   * was not reversible in the product: a removed diver matched no search, sat
   * in no roster view, and their record 404'd, so the only way back was the few
   * seconds the undo toast was on screen. These are the two reads that put a
   * removed diver back within a staffer's reach.
   */
  describe("finding a removed diver again", () => {
    /** The seeded shop owner — the only role allowed to erase (H-20260724-staff-role-reach). */
    async function ownerId(db: AppDb, shopId: string) {
      const [row] = await db
        .select({ id: peopleWithRemoved.id })
        .from(peopleWithRemoved)
        .where(
          and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.fullName, "Dana Reyes")),
        );
      if (!row) throw new Error("seed owner missing");
      return row.id;
    }

    async function removedDiver(db: AppDb, shopId: string) {
      const diver = await createDiver(db, {
        shopId,
        fullName: "Archived Alex",
        email: "alex@example.com",
      });
      if (!diver) throw new Error("diver insert failed");
      expect(await deleteDiver(db, shopId, diver.id)).toBe(true);
      return diver;
    }

    it("lists removed divers under their own view, and nowhere else", async () => {
      const { db, shop } = ctx;
      const diver = await removedDiver(db, shop.id);

      const removed = await listDiverSummaries(db, shop.id, { filter: "removed", limit: 1000 });
      expect(removed.divers.map((row) => row.id)).toContain(diver.id);
      // The removed view is *only* removed people — an active roster leaking
      // into it would read as "everyone is removed".
      expect(removed.divers.every((row) => row.deletedAt !== null)).toBe(true);

      // Every other view is untouched: this is a way to see a removal, not an
      // un-removal, and nothing operational may pick these people up.
      for (const filter of ["all", "diving_today", "needs_attention", "missing_contact"] as const) {
        const page = await listDiverSummaries(db, shop.id, { filter, limit: 1000 });
        expect(page.divers.some((row) => row.id === diver.id)).toBe(false);
      }
    });

    it("searches within the removed view, so a long list is still navigable", async () => {
      const { db, shop } = ctx;
      const diver = await removedDiver(db, shop.id);

      const byName = await listDiverSummaries(db, shop.id, {
        filter: "removed",
        query: "Archived",
      });
      expect(byName.divers.map((row) => row.id)).toEqual([diver.id]);
      expect(byName.total).toBe(1);
      // And the same search over the active roster still finds nobody.
      expect((await listDiverSummaries(db, shop.id, { query: "Archived" })).total).toBe(0);
    });

    it("keeps an erased record out of the removed view — there is no way back for one", async () => {
      const { db, shop } = ctx;
      const diver = await removedDiver(db, shop.id);
      const erased = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: await ownerId(db, shop.id),
      });
      expect(erased.ok).toBe(true);

      // `restoreDiver` refuses an erased record, so listing it under a view
      // whose only affordance is Restore would be a button that can never work.
      const removed = await listDiverSummaries(db, shop.id, { filter: "removed", limit: 1000 });
      expect(removed.divers.some((row) => row.id === diver.id)).toBe(false);
      expect(await restoreDiver(db, shop.id, diver.id)).toBe(false);
    });

    it("opens the removed diver's record on request, so the restore has somewhere to live", async () => {
      const { db, shop } = ctx;
      const diver = await removedDiver(db, shop.id);

      // The default is unchanged — every caller that drives shop work still
      // sees nothing.
      expect(await getDiverProfile(db, shop.id, diver.id)).toBeNull();

      const profile = await getDiverProfile(db, shop.id, diver.id, { includeRemoved: true });
      expect(profile?.person.id).toBe(diver.id);
      // The page needs to be able to tell which one it got.
      expect(profile?.person.deletedAt).toBeInstanceOf(Date);

      expect(await restoreDiver(db, shop.id, diver.id)).toBe(true);
      const restored = await getDiverProfile(db, shop.id, diver.id, { includeRemoved: true });
      expect(restored?.person.deletedAt).toBeNull();
    });

    it("still refuses an erased record even with removed records included", async () => {
      const { db, shop } = ctx;
      const diver = await removedDiver(db, shop.id);
      await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: await ownerId(db, shop.id),
      });
      expect(await getDiverProfile(db, shop.id, diver.id, { includeRemoved: true })).toBeNull();
    });

    it("does not open another shop's removed diver", async () => {
      const { db, shop } = ctx;
      const otherShop = await insertShop(db, {
        name: "Other Shop",
        slug: "other-shop-removed-diver-test",
        timezone: "UTC",
      });
      const diver = await removedDiver(db, shop.id);
      // A copied URL is the whole attack here: the record is reachable now, so
      // the tenant clause is what keeps it reachable only from its own shop.
      expect(
        await getDiverProfile(db, otherShop.id, diver.id, { includeRemoved: true }),
      ).toBeNull();
      expect(
        (await listDiverSummaries(db, otherShop.id, { filter: "removed", limit: 1000 })).divers,
      ).toEqual([]);
    });

    /**
     * The live case, which the removed one above does not cover: "another
     * shop's id with this shop's person" must never read somebody else's
     * roster.
     */
    it("does not open another shop's live diver", async () => {
      const { db, shop } = ctx;
      const otherShop = await insertShop(db, {
        name: "Other Shop",
        slug: "other-shop-live-diver-test",
        timezone: "UTC",
      });
      const summaries = (await listDiverSummaries(db, shop.id, { limit: 1000 })).divers;
      const priya = summaries.find((row) => row.fullName === "Priya Sharma");
      if (!priya) throw new Error("seed is missing Priya Sharma");
      // She reads from her own shop, so a null below is the tenant clause and
      // not an empty database.
      expect(await getDiverProfile(db, shop.id, priya.id)).not.toBeNull();
      expect(await getDiverProfile(db, otherShop.id, priya.id)).toBeNull();
    });
  });

  it("frees a deleted diver's email for a genuinely new person, and refuses to restore into a collision (CR-008)", async () => {
    const { db, shop } = ctx;
    const original = await createDiver(db, {
      shopId: shop.id,
      fullName: "Archived Alex",
      email: "alex@example.com",
    });
    if (!original) throw new Error("diver insert failed");
    expect(await deleteDiver(db, shop.id, original.id)).toBe(true);

    // The email is free while Alex's record is soft-deleted — a genuinely
    // new person can take it.
    const replacement = await createDiver(db, {
      shopId: shop.id,
      fullName: "New Alex",
      email: "Alex@Example.com",
    });
    expect(replacement).not.toBeNull();
    expect(replacement?.id).not.toBe(original.id);

    // Restoring the original would now collide with the replacement's live
    // row — refused, not a silent identity clobber.
    expect(await restoreDiver(db, shop.id, original.id)).toBe(false);
  });
});

describe("findSimilarDivers name similarity and exact matching", () => {
  it("finds exact and case-insensitive name matches, and similar names using trigram similarity", async () => {
    const { db, shop } = ctx;

    // Create a diver to match
    const baseDiver = await createDiver(db, {
      shopId: shop.id,
      fullName: "Johnathan Doe",
      email: "johndoe@example.com",
    });
    expect(baseDiver).not.toBeNull();

    // Exact case-insensitive match
    const exactMatches = await findSimilarDivers(db, shop.id, "johnathan doe");
    expect(exactMatches).toHaveLength(1);
    expect(exactMatches[0].fullName).toBe("Johnathan Doe");

    // Similar match (typo / abbreviation)
    const similarMatches = await findSimilarDivers(db, shop.id, "Jonathan Do");
    expect(similarMatches).toHaveLength(1);
    expect(similarMatches[0].fullName).toBe("Johnathan Doe");

    // Unrelated name should not match
    const noMatches = await findSimilarDivers(db, shop.id, "Jane Smith");
    expect(noMatches).toHaveLength(0);
  });

  /**
   * H-20260916-unconfirmed-identity-withhold-cost: the date of birth is the fact that tells two
   * people
   * with one name apart, so it rides on every candidate, and a record nobody
   * has dated stays null rather than inventing one.
   */
  it("carries each candidate's date of birth, and null where none is on file", async () => {
    const { db, shop } = ctx;
    const dated = await createDiver(db, {
      shopId: shop.id,
      fullName: "Wilhelmina Oyelaran",
      email: "w.oyelaran.dated@example.com",
    });
    const undated = await createDiver(db, {
      shopId: shop.id,
      fullName: "Wilhelmina Oyelaran",
      email: "w.oyelaran.undated@example.com",
    });
    if (!dated || !undated) throw new Error("createDiver refused a candidate");
    // Dated the way a record usually gets one: on the diver record, later.
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: "1984-03-09" })
      .where(eq(peopleWithRemoved.id, dated.id));

    const matches = await findSimilarDivers(db, shop.id, "Wilhelmina Oyelaran");
    const birthDates = new Map(matches.map((match) => [match.id, match.dateOfBirth]));

    expect(birthDates.get(dated.id)).toBe("1984-03-09");
    expect(birthDates.get(undated.id)).toBeNull();
  });
});

/**
 * **The evidence half of the counter's prompt**. Five names is
 * not an answer — the name is what the staffer just typed, which is why every
 * candidate is on the list. The day the shop last had that person on a boat is
 * what makes "is this the same Nadia who dived yesterday?" answerable, and it
 * is the day `diveDay()` counts (`src/db/trips/dive-days.ts`), the rule
 * the recap's own count reads too, so the counter can never name a day the
 * diver's keepsake refuses.
 *
 * The cases below pin the rule's edges; without the logged-dive escape the
 * counter goes quiet on exactly the days a shop's own records disagree with
 * the status column.
 */
