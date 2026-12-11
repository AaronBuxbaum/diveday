import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { bookings, peopleWithRemoved, rentalFitProfiles } from "@/db/schema";
import { setShopRentalItems } from "@/db/shop-setup/shops.test-support";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import {
  rentalFitSizeText as fitSize,
  rentalFitWeightPreferenceText as fitWeight,
} from "@/lib/gear/rental-fit-text";
import { NOTHING_RENTED, RENTABLE_ITEMS, rentalFitCompleteness } from "@/lib/gear/rentals";
import { nowDate } from "@/lib/time/clock";
import { rentalFitLine } from "@/lib/trips/dive-prep";
import { fileScopedShopContext } from "@/test/db";
import { createNitroxCertification, reviewNitroxCertification } from "./nitrox";
import {
  applyPaidRentalKindsToFit,
  confirmRentalFitSize,
  countFitsAskingForDroppedItems,
  fitConfirmationForDiver,
  getRentalFit,
  listTripPrepDivers,
  recordPaidRentalKinds,
  recordRentalFit,
  recordRentalFitNote,
  rentalFitByBooking,
  setNeedsStaffFit,
  toDiverRentalFit,
} from "./rental-fit";

async function context() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("open trip missing");
  return { db, shop, shopId: shop.id, tripId: open.id };
}
async function bookVisitor(db: AppDb, shopId: string, tripId: string, fullName: string) {
  const email = `${fullName.toLowerCase().replace(/\s+/g, ".")}@example.com`;
  const outcome = await createBooking(db, { actor: "staff", shopId, tripId, fullName, email });
  if (!outcome.ok) throw new Error("expected booking to succeed");
  const [diver] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(and(eq(peopleWithRemoved.shopId, shopId), eq(peopleWithRemoved.email, email)))
    .limit(1);
  if (!diver) throw new Error("diver missing");
  return { bookingId: outcome.bookingId, personId: diver.id };
}

function baseFitInput(shopId: string, personId: string) {
  return {
    shopId,
    personId,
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
    bootSize: fitSize.parse("9"),
    finSize: fitSize.parse("M"),
    weightPreference: fitWeight.parse("12 lbs"),
  };
}

// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("recordRentalFit / getRentalFit", () => {
  it("creates a fit and reads it back", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    const saved = await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      note: "Runs cold",
    });
    expect(saved).toMatchObject({ personId, shopId, bcdSize: "M", note: "Runs cold" });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched).toMatchObject({ personId, bcdSize: "M", note: "Runs cold" });
  });

  it("upserts on a second save rather than duplicating the profile", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    const first = await recordRentalFit(db, baseFitInput(shopId, personId));
    const second = await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      bcdSize: fitSize.parse("L"),
    });
    expect(second?.id).toBe(first?.id);

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched?.bcdSize).toBe("L");
  });

  it("preserves an existing note when the caller omits the note field", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      note: "Titanium hip, runs heavy",
    });
    // Staff correcting a boot size through a form that never carried the note field.
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), bootSize: fitSize.parse("10") });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched?.note).toBe("Titanium hip, runs heavy");
    expect(fetched?.bootSize).toBe("10");
  });

  it("leaves a size the caller never posted alone, and still clears one sent empty", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFit(db, baseFitInput(shopId, personId));

    // A shop that has turned weights off in its rental catalog renders no
    // weight box, so its form posts no `weightPreference` key at all. The
    // save must go through, and must not blank what the diver already gave
    // -- re-adding the item would otherwise show an empty box.
    const { weightPreference: _dropped, ...withoutWeights } = baseFitInput(shopId, personId);
    const saved = await recordRentalFit(db, { ...withoutWeights, bcdSize: fitSize.parse("L") });
    expect(saved).not.toBeNull();

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched?.weightPreference).toBe("12 lbs");
    expect(fetched?.bcdSize).toBe("L");

    // Absent and empty stay different answers: a box the shop *does* render,
    // emptied on purpose, is the diver taking the size back.
    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      weightPreference: fitWeight.parse("  "),
    });
    expect((await getRentalFit(db, shopId, personId))?.weightPreference).toBeNull();
  });

  it("clears the note when the caller explicitly sends an empty note", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFit(db, { ...baseFitInput(shopId, personId), note: "Temporary note" });
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), note: "  " });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched?.note).toBeNull();
  });

  it("refuses to write a fit for a person who belongs to a different shop", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    const saved = await recordRentalFit(db, {
      ...baseFitInput("99999999-8888-4777-8666-555555555555", personId),
    });
    expect(saved).toBeNull();
    // Nothing was written under the real shop either.
    expect(await getRentalFit(db, shopId, personId)).toBeNull();
  });

  /**
   * The drysuit size is the diver's own answer, so it has to survive the save
   * *and* the diver-facing projection — a column that stops at the boundary
   * would come back blank on the form that wrote it.
   */
  it("round-trips the drysuit size, including out to the diver's own projection", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsDrysuit: true,
      drysuitSize: fitSize.parse("  ML  "),
    });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched?.drysuitSize).toBe("ML");
    expect(toDiverRentalFit(fetched)?.drysuitSize).toBe("ML");
  });

  it("leaves a stored drysuit size alone when the caller never posts one", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsDrysuit: true,
      drysuitSize: fitSize.parse("MT"),
    });
    // A shop that has since dropped drysuits from its catalog posts no
    // `drysuitSize` key at all — the same rule every other size column keeps.
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), bcdSize: fitSize.parse("L") });

    expect((await getRentalFit(db, shopId, personId))?.drysuitSize).toBe("MT");
  });

  it("writes a hood and gloves as two answers with a size each (H-20261007-hood-glove-sizes)", async () => {
    const { db, shop, shopId, tripId } = await context();
    await setShopRentalItems(db, shopId, [...shop.rentalItems, "hood", "gloves"]);
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsHood: false,
      rentsGloves: true,
      hoodSize: fitSize.parse(""),
      gloveSize: fitSize.parse("  L "),
    });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched).toMatchObject({ rentsHood: false, rentsGloves: true, gloveSize: "L" });
    expect(fetched?.hoodSize).toBeNull();
    expect(toDiverRentalFit(fetched)).toMatchObject({ rentsGloves: true, gloveSize: "L" });

    // A shop that stops renting hoods leaves the diver's hood answer standing.
    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsHood: true,
      hoodSize: fitSize.parse("M"),
    });
    await setShopRentalItems(
      db,
      shopId,
      shop.rentalItems.filter((kind) => kind !== "hood"),
    );
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), rentsHood: false });
    expect((await getRentalFit(db, shopId, personId))?.rentsHood).toBe(true);
  });

  it("returns null for a person with no fit on file", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    expect(await getRentalFit(db, shopId, personId)).toBeNull();
  });

  /**
   * **The other half of the absent-key rule**. The sizes are
   * defended; the `rents_*` booleans must be too, or recomputing them
   * from the post means a shop dropping an item from its catalog
   * turned its flag off on the next save of any diver's fit while the size was
   * preserved by the very defence protecting sizes. The piece left that diver's
   * packing list and the size sat behind it recording a fit nobody would act on.
   */
  describe("an item the shop no longer offers", () => {
    const withoutDrysuit = (items: readonly string[]) => items.filter((k) => k !== "drysuit");
    // The demo catalog does not rent drysuits, so each
    // case starts from one that does.
    const withDrysuit = (items: readonly string[]) => [...withoutDrysuit(items), "drysuit"];

    it("keeps the flag as well as the size when a form could not have asked", async () => {
      const { db, shop, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
      await setShopRentalItems(db, shopId, withDrysuit(shop.rentalItems));

      await recordRentalFit(db, {
        ...baseFitInput(shopId, personId),
        rentsWetsuit: false,
        rentsDrysuit: true,
        drysuitSize: fitSize.parse("MT"),
      });
      await setShopRentalItems(db, shopId, withoutDrysuit(shop.rentalItems));

      // What a caller derives once the shop stops offering the suit: `false`
      // from a question the form never put to the diver. (A full fit form posts
      // the diver's stored suit choice instead, which `offeredSuitChoices`
      // keeps on the list for exactly this case.)
      await recordRentalFit(db, {
        ...baseFitInput(shopId, personId),
        rentsWetsuit: false,
        rentsDrysuit: false,
        bcdSize: fitSize.parse("L"),
      });

      const fetched = await getRentalFit(db, shopId, personId);
      expect(fetched?.rentsDrysuit).toBe(true);
      expect(fetched?.drysuitSize).toBe("MT");
      expect(fetched?.bcdSize).toBe("L");
    });

    it("gives the diver their own answer back when the shop re-adds it", async () => {
      const { db, shop, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
      await setShopRentalItems(db, shopId, withDrysuit(shop.rentalItems));

      await recordRentalFit(db, {
        ...baseFitInput(shopId, personId),
        rentsWetsuit: false,
        rentsDrysuit: true,
        drysuitSize: fitSize.parse("MT"),
      });
      await setShopRentalItems(db, shopId, withoutDrysuit(shop.rentalItems));
      await recordRentalFit(db, {
        ...baseFitInput(shopId, personId),
        rentsWetsuit: false,
        rentsDrysuit: false,
      });
      await setShopRentalItems(db, shopId, withDrysuit(shop.rentalItems));

      // Deliberate: it is still the diver's answer, nobody retracted it, and
      // the alternative is a shop's catalog edit speaking for a diver who was
      // never asked.
      const fetched = await getRentalFit(db, shopId, personId);
      expect(fetched?.rentsDrysuit).toBe(true);
      expect(fetched?.drysuitSize).toBe("MT");
    });

    it("still lets the diver untick a box the shop does offer", async () => {
      const { db, shop, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
      await setShopRentalItems(db, shopId, withDrysuit(shop.rentalItems));

      await recordRentalFit(db, { ...baseFitInput(shopId, personId), rentsDrysuit: true });
      // The ordinary path, and the one a careless fix breaks: a flag that can
      // never be turned off is a worse bug than the one above.
      await recordRentalFit(db, { ...baseFitInput(shopId, personId), rentsDrysuit: false });

      const fetched = await getRentalFit(db, shopId, personId);
      expect(fetched?.rentsDrysuit).toBe(false);
      expect(fetched?.rentsRegulator).toBe(false);
      expect(fetched?.rentsBcd).toBe(true);
    });

    it("records no claim at all on a diver's first fit", async () => {
      const { db, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
      // A shop that rents wetsuits and nothing else. If five of the eleven
      // columns defaulted to **true**, "leave an unasked column
      // alone" on a brand-new row would put a BCD, a regulator, a mask,
      // fins and weights on this diver's packing list that nobody ever ticked.
      // The defaults are `false` now and the assertions below hold either way,
      // which is the point: this test is what proved the base could go.
      await setShopRentalItems(db, shopId, ["wetsuit"]);

      await recordRentalFit(db, { ...baseFitInput(shopId, personId), rentsBcd: true });

      const fetched = await getRentalFit(db, shopId, personId);
      expect(fetched?.rentsWetsuit).toBe(true);
      expect(fetched?.rentsBcd).toBe(false);
      expect(fetched?.rentsRegulator).toBe(false);
      expect(fetched?.rentsFins).toBe(false);
      expect(fetched?.rentsWeights).toBe(false);
    });

    it("records no claim on a row that existed only for the diver's note", async () => {
      const { db, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
      await setShopRentalItems(db, shopId, ["wetsuit"]);
      // `recordRentalFitNote` creates the row with `fit_stated_at` null: no answer
      // has been given, and nothing — neither the writer nor the schema — may
      // invent one on the diver's behalf.
      await recordRentalFitNote(db, { shopId, personId, note: "Titanium hip, runs heavy" });

      await recordRentalFit(db, { ...baseFitInput(shopId, personId), rentsWetsuit: true });

      const fetched = await getRentalFit(db, shopId, personId);
      expect(fetched?.note).toBe("Titanium hip, runs heavy");
      expect(fetched?.rentsWetsuit).toBe(true);
      expect(fetched?.rentsBcd).toBe(false);
      expect(fetched?.rentsWeights).toBe(false);
    });

    it("claims nothing on a row inserted with no flags at all", async () => {
      const { db, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
      // Straight past every writer, which is the only way to read the schema's
      // own opinion. Five of these defaulted to `true` and two
      // separate defences existed to stop that reaching a packing list; this is
      // the assertion that lets both of them go.
      await db.insert(rentalFitProfiles).values({ shopId, personId });

      const fetched = await getRentalFit(db, shopId, personId);
      expect(fetched).toMatchObject(NOTHING_RENTED);
      // And still not a fit: a row claiming nothing is not a diver who answered
      // "nothing", which is what the discriminator is for.
      expect(fetched?.fitStatedAt).toBeNull();
    });

    it("refuses the save outright when the shop's catalog cannot be read", async () => {
      const { db, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
      // The state the reader defends against, and the only way a test can
      // build it: `people.shop_id` has a foreign key, so no app path can point
      // a diver at a shop with no row behind it. With the constraint off, the
      // catalog read comes back empty — and an empty *catalog* is a legitimate
      // answer ("this shop rents nothing"), which is exactly why an empty
      // *result* must not be read as one: what the writer would otherwise send
      // is eleven `false`s and a `fit_stated_at`, a fit claiming nothing on a
      // diver nobody asked (`dive-domain-expert` review).
      //
      // Without the refusal this does not fail quietly either — the same
      // missing row breaks `rental_fit_profiles_shop_id_shops_id_fkey` and the
      // caller gets an opaque database error where it already knows how to
      // render a null.
      const shopWithNoRow = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
      await db.execute(sql`alter table people drop constraint people_shop_id_shops_id_fkey`);
      await db
        .update(peopleWithRemoved)
        .set({ shopId: shopWithNoRow })
        .where(eq(peopleWithRemoved.id, personId));

      expect(
        await recordRentalFit(db, {
          ...baseFitInput(shopWithNoRow, personId),
          rentsBcd: true,
        }),
      ).toBeNull();
      const [profile] = await db
        .select()
        .from(rentalFitProfiles)
        .where(eq(rentalFitProfiles.personId, personId));
      expect(profile).toBeUndefined();
    });
  });
});

/**
 * **One diver, one suit** (H-20260916-rental-fit-describe-shop). Held in the writer,
 * because four surfaces write these columns and a rule only the forms keep is
 * the one the next caller forgets; the table's check constraints refuse what
 * the writer does not resolve.
 */
describe("recordRentalFit: one suit", () => {
  const withDrysuit = (items: readonly string[]) => [
    ...items.filter((k) => k !== "drysuit"),
    "drysuit",
  ];

  it("keeps the drysuit when a post asks for both suits, and records the diver as dry", async () => {
    const { db, shop, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await setShopRentalItems(db, shopId, withDrysuit(shop.rentalItems));

    // No form sends this any more, but a hand post or a half-hydrated form can.
    // Two suits came off the wall for one departure, and the drysuit's
    // consequences won silently on the packing list.
    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsWetsuit: true,
      rentsDrysuit: true,
    });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched).toMatchObject({ rentsWetsuit: false, rentsDrysuit: true, divesDry: true });
  });

  it("clears the drysuit and the dry answer when the diver ticks a wetsuit", async () => {
    const { db, shop, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await setShopRentalItems(db, shopId, withDrysuit(shop.rentalItems));
    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsWetsuit: false,
      rentsDrysuit: true,
    });

    // The booking-time picker: a priced list with no suit question of its own.
    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsWetsuit: true,
      rentsDrysuit: false,
    });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched).toMatchObject({ rentsWetsuit: true, rentsDrysuit: false, divesDry: false });
  });

  it("records a diver in their own drysuit, renting no suit from us", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsWetsuit: false,
      rentsDrysuit: false,
      divesDry: true,
    });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched).toMatchObject({ rentsWetsuit: false, rentsDrysuit: false, divesDry: true });
    // And the packing list stops printing their wetsuit number (the base fit
    // rents weights at "12 lbs").
    const line = rentalFitLine(fetched);
    const weights = line.state === "rents" ? line.items.find((i) => i.kind === "weights") : null;
    expect(weights).toEqual({ kind: "weights", size: null, drysuitWeightCheck: true });
  });

  it("clears a rented wetsuit when the diver says they dive dry", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFit(db, { ...baseFitInput(shopId, personId), divesDry: true });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched).toMatchObject({ rentsWetsuit: false, divesDry: true });
  });

  it("lets a wet answer clear a drysuit the shop no longer rents", async () => {
    const { db, shop, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await setShopRentalItems(db, shopId, withDrysuit(shop.rentalItems));
    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsWetsuit: false,
      rentsDrysuit: true,
    });
    await setShopRentalItems(
      db,
      shopId,
      shop.rentalItems.filter((k) => k !== "drysuit"),
    );

    // The diver answered the suit question, which is not the silence the
    // catalog rule protects: a stale drysuit flag must not outlive it.
    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsWetsuit: false,
      rentsDrysuit: false,
      divesDry: false,
    });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched).toMatchObject({ rentsDrysuit: false, divesDry: false });
  });

  it("leaves the dry answer alone when a save says nothing about the suit", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await recordRentalFit(db, {
      ...baseFitInput(shopId, personId),
      rentsWetsuit: false,
      divesDry: true,
    });

    // A booking-time pick of weights alone: no suit rented, nothing said.
    await recordRentalFit(db, {
      shopId,
      personId,
      rentsWetsuit: false,
      rentsDrysuit: false,
      rentsWeights: true,
    });

    expect((await getRentalFit(db, shopId, personId))?.divesDry).toBe(true);
  });

  it("refuses two suits at the table, whatever writer tries it", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    // A writer that bypasses `recordRentalFit` meets the check constraints.
    await expect(
      db
        .insert(rentalFitProfiles)
        .values({ shopId, personId, ...NOTHING_RENTED, rentsWetsuit: true, rentsDrysuit: true }),
    ).rejects.toThrow();
    await expect(
      db
        .insert(rentalFitProfiles)
        .values({ shopId, personId, ...NOTHING_RENTED, rentsWetsuit: true, divesDry: true }),
    ).rejects.toThrow();
  });
});

/**
 * The diver's own words to the crew, saved on their own. The note used to ride
 * along with the gear form's sizes and checkboxes; it is its own question on
 * `/ready` now, so it needs a writer that touches nothing else —
 * a diver adding "titanium hip, I run heavy" must not blank the sizes they set
 * last week.
 */
describe("recordRentalFitNote", () => {
  it("writes a note for a diver with no fit on file yet", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    const saved = await recordRentalFitNote(db, { shopId, personId, note: "Titanium hip." });
    expect(saved).not.toBeNull();
    expect((await getRentalFit(db, shopId, personId))?.note).toBe("Titanium hip.");
  });

  it("does not state a fit, so a note-only diver packs nothing", async () => {
    // The bug this column exists to stop. Every `rents_*` column defaults to
    // **true**, so the row this writer creates would otherwise read as a diver
    // renting a BCD, regulator, wetsuit, boots, mask, fins and weights — seven
    // pieces, no sizes, none of them asked for — on the boat's packing list.
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    await recordRentalFitNote(db, { shopId, personId, note: "Bringing my own mask." });

    const fit = await getRentalFit(db, shopId, personId);
    expect(fit?.fitStatedAt).toBeNull();
    // Read exactly as a missing row is: nothing to pack from.
    expect(rentalFitLine(fit)).toEqual({ state: "not_recorded" });
  });

  it("leaves a stated fit stated when the note is rewritten", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await recordRentalFit(db, baseFitInput(shopId, personId));

    await recordRentalFitNote(db, { shopId, personId, note: "Titanium hip." });

    const fit = await getRentalFit(db, shopId, personId);
    expect(fit?.fitStatedAt).not.toBeNull();
    expect(rentalFitLine(fit)).toMatchObject({ state: "rents" });
  });

  it("leaves every size and rental choice untouched", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), note: "First words" });

    await recordRentalFitNote(db, { shopId, personId, note: "Second words" });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched?.note).toBe("Second words");
    expect(fetched?.bcdSize).toBe("M");
    expect(fetched?.wetsuitSize).toBe("3 mm / M");
    expect(fetched?.weightPreference).toBe("12 lbs");
    expect(fetched?.rentsBcd).toBe(true);
  });

  it("clears the note when the diver empties the box", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), note: "Temporary note" });

    await recordRentalFitNote(db, { shopId, personId, note: "  " });

    const fetched = await getRentalFit(db, shopId, personId);
    expect(fetched?.note).toBeNull();
    // ...and the fit itself survived the clearing.
    expect(fetched?.bcdSize).toBe("M");
  });

  it("refuses to write a note for a person who belongs to a different shop", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    const saved = await recordRentalFitNote(db, {
      shopId: "99999999-8888-4777-8666-555555555555",
      personId,
      note: "Not mine to write",
    });
    expect(saved).toBeNull();
    expect(await getRentalFit(db, shopId, personId)).toBeNull();
  });
});

describe("setNeedsStaffFit (H-20260724-initial-gear-policy-sizing fallback)", () => {
  it("flags a diver with a note, then clears both on resolve", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Fit Fallback");
    await recordRentalFit(db, baseFitInput(shopId, personId));

    const flagged = await setNeedsStaffFit(db, {
      shopId,
      personId,
      needed: true,
      note: "No L BCD in stock",
    });
    expect(flagged?.needsStaffFitAt).toBeInstanceOf(Date);
    expect(flagged?.needsStaffFitNote).toBe("No L BCD in stock");

    const cleared = await setNeedsStaffFit(db, { shopId, personId, needed: false });
    expect(cleared?.needsStaffFitAt).toBeNull();
    // The stale note goes with the flag — it described a shortage that's over.
    expect(cleared?.needsStaffFitNote).toBeNull();
  });

  it("leaves the flag alone when the diver's sizes are edited", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Sticky Flag");
    await recordRentalFit(db, baseFitInput(shopId, personId));
    await setNeedsStaffFit(db, { shopId, personId, needed: true, note: "No L BCD" });

    // A stale flag costs one extra look; a silently-cleared one puts a diver in
    // gear nobody checked. Only the explicit clear above may take it down.
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), bcdSize: fitSize.parse("S") });
    const after = await getRentalFit(db, shopId, personId);
    expect(after?.bcdSize).toBe("S");
    expect(after?.needsStaffFitAt).toBeInstanceOf(Date);
  });

  it("returns null for a diver with no fit on file to flag against", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "No Fit Yet");
    expect(await setNeedsStaffFit(db, { shopId, personId, needed: true })).toBeNull();
  });
});

/**
 * **Recall, not inference** (ADR 20260904-reef-all-the-way-down, D14).
 *
 * The diver-facing half of the evening's "Keep it": one sentence naming the
 * staffer, the piece and roughly when. The reader's refusals matter as much as
 * its answer — a half-present confirmation renders no sentence, which is what
 * stops "somebody kept your BCD" reaching a diver after the staffer who did it
 * was anonymized. What the writer may move is guarded beside `confirmRentalFitSize`
 * below; here the rule is that only the kept piece changed.
 */
describe("fitConfirmationForDiver", () => {
  it("reads back who kept which piece, and when", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Kept Fit");
    const { personId: staffId } = await bookVisitor(db, shopId, tripId, "Keiko Tanaka");
    await recordRentalFit(db, baseFitInput(shopId, personId));

    expect(
      await confirmRentalFitSize(db, {
        shopId,
        personId,
        kind: "bcd",
        size: "L",
        confirmedByPersonId: staffId,
      }),
    ).toBe("saved");

    const fit = await getRentalFit(db, shopId, personId);
    expect(await fitConfirmationForDiver(db, shopId, personId)).toEqual({
      staffFullName: "Keiko Tanaka",
      item: "bcd",
      confirmedAt: fit?.fitConfirmedAt,
    });
    // Only the piece that was kept moved. The rest of the fit is where the
    // diver left it, which is what stops one evening tap rewriting a record.
    expect(fit?.wetsuitSize).toBe("3 mm / M");
    expect(fit?.finSize).toBe("M");
    expect(fit?.weightPreference).toBe("12 lbs");
  });

  it("says nothing at all with no confirmation on file", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Nothing To Keep");
    await recordRentalFit(db, baseFitInput(shopId, personId));
    expect(await fitConfirmationForDiver(db, shopId, personId)).toBeNull();
  });

  it("says nothing at all when the staffer who kept it is gone", async () => {
    // The erasure path nulls `fit_confirmed_by`. A line reading "somebody kept
    // your BCD" would be worse than no line, so the whole thing ages out.
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Anonymized Keeper");
    const { personId: staffId } = await bookVisitor(db, shopId, tripId, "Gone Keeper");
    await recordRentalFit(db, baseFitInput(shopId, personId));
    await confirmRentalFitSize(db, {
      shopId,
      personId,
      kind: "bcd",
      size: "L",
      confirmedByPersonId: staffId,
    });
    await db
      .update(rentalFitProfiles)
      .set({ fitConfirmedBy: null })
      .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)));

    expect(await fitConfirmationForDiver(db, shopId, personId)).toBeNull();
  });

  it("says nothing when only the clock was stamped", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Half A Record");
    const { personId: staffId } = await bookVisitor(db, shopId, tripId, "Half Keeper");
    await recordRentalFit(db, baseFitInput(shopId, personId));
    await db
      .update(rentalFitProfiles)
      .set({ fitConfirmedAt: new Date("2026-09-01T12:00:00Z"), fitConfirmedBy: staffId })
      .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)));

    expect(await fitConfirmationForDiver(db, shopId, personId)).toBeNull();
  });
});

describe("listTripPrepDivers", () => {
  it("lists the active roster with fit and live nitrox verification", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId: fittedBooking, personId: fittedPerson } = await bookVisitor(
      db,
      shopId,
      tripId,
      "Nora Quinn",
    );
    const { bookingId: bareBooking } = await bookVisitor(db, shopId, tripId, "Priya Patel");
    await recordRentalFit(db, baseFitInput(shopId, fittedPerson));

    const cert = await createNitroxCertification(db, {
      shopId,
      personId: fittedPerson,
      agency: "padi",
      identifier: "NX-PREP-1",
    });
    if (!cert) throw new Error("cert insert failed");
    await reviewNitroxCertification(db, { shopId, certificationId: cert.id, status: "verified" });

    const rows = await listTripPrepDivers(db, shopId, tripId);
    const fitted = rows.find((r) => r.bookingId === fittedBooking);
    const bare = rows.find((r) => r.bookingId === bareBooking);
    expect(fitted).toMatchObject({ fullName: "Nora Quinn", hasVerifiedNitroxCard: true });
    expect(fitted?.fit).toMatchObject({ bcdSize: "M" });
    expect(bare).toMatchObject({
      fullName: "Priya Patel",
      fit: null,
      hasVerifiedNitroxCard: false,
    });
  });

  it("excludes a canceled booking from the active roster", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await cancelBooking(db, shopId, bookingId);

    const rows = await listTripPrepDivers(db, shopId, tripId);
    expect(rows.some((r) => r.bookingId === bookingId)).toBe(false);
  });

  it("packs nothing of the matched diver's for a held seat (issue #2144)", async () => {
    // A held seat may be somebody else on the matched record: a child booked
    // with a parent's email. The parent's sizes and verified nitrox card are
    // facts about the parent, never about whoever walks up the gangway.
    const { db, shopId, tripId } = await context();
    const held = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Helen Marsh", "Tom Marsh");
    const confirmed = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Ruth Ames", null);

    const rows = await listTripPrepDivers(db, shopId, tripId);
    expect(rows.find((r) => r.bookingId === held.bookingId)).toMatchObject({
      fullName: "Tom Marsh",
      fit: null,
      hasVerifiedNitroxCard: false,
      identityHeld: true,
    });
    expect(rows.find((r) => r.bookingId === confirmed.bookingId)).toMatchObject({
      fullName: "Ruth Ames",
      fit: { bcdSize: "M" },
      hasVerifiedNitroxCard: true,
      identityHeld: false,
    });

    const fits = await rentalFitByBooking(db, shopId, tripId);
    expect(fits.get(held.bookingId)).toBeNull();
    expect(fits.get(confirmed.bookingId)).toMatchObject({ bcdSize: "M" });
  });
});

describe("paid rental kinds on a held seat (dive-domain review of issue #2144)", () => {
  it("keeps what the checkout charged for on the booking and lists it for a held seat only", async () => {
    // The fit is the matched person's and is never written from a held seat's
    // checkout, so the booking itself is the only place the paid gear lives.
    const { db, shopId, tripId } = await context();
    const held = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Helen Marsh", "Tom Marsh");
    const confirmed = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Ruth Ames", null);
    for (const seat of [held, confirmed]) {
      await recordPaidRentalKinds(db, {
        shopId,
        bookingId: seat.bookingId,
        kinds: ["wetsuit", "nitrox", "bogus", "regulator", "wetsuit"],
      });
    }

    const [stored] = await db
      .select({ kinds: bookings.paidRentalKinds })
      .from(bookings)
      .where(eq(bookings.id, held.bookingId));
    expect(stored?.kinds).toEqual(["wetsuit", "regulator"]);

    const rows = await listTripPrepDivers(db, shopId, tripId);
    expect(rows.find((r) => r.bookingId === held.bookingId)?.paidRentalKinds).toEqual([
      "wetsuit",
      "regulator",
    ]);
    // A confirmed seat's fit already carries it; the list would double the rack.
    expect(rows.find((r) => r.bookingId === confirmed.bookingId)?.paidRentalKinds).toEqual([]);
  });

  it("never writes another shop's booking", async () => {
    const { db, shopId, tripId } = await context();
    const seat = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    const written = await recordPaidRentalKinds(db, {
      shopId: "00000000-0000-4000-8000-000000000000",
      bookingId: seat.bookingId,
      kinds: ["bcd"],
    });
    expect(written).toBe(false);
    const [stored] = await db
      .select({ kinds: bookings.paidRentalKinds })
      .from(bookings)
      .where(eq(bookings.id, seat.bookingId));
    expect(stored?.kinds).toEqual([]);
  });

  it("applies the paid pieces to the fit once the desk has confirmed who it is", async () => {
    const { db, shopId, tripId } = await context();
    const held = await heldSeatOnFittedNitroxDiver(db, shopId, tripId, "Helen Marsh", "Tom Marsh");
    await recordPaidRentalKinds(db, {
      shopId,
      bookingId: held.bookingId,
      kinds: ["regulator", "dive_computer"],
    });

    // Still held: the fit is somebody's whose identity is unproven.
    expect(await applyPaidRentalKindsToFit(db, { shopId, bookingId: held.bookingId })).toBe(false);
    expect(await getRentalFit(db, shopId, held.personId)).toMatchObject({
      rentsBcd: true,
      rentsRegulator: false,
    });

    await db
      .update(bookings)
      .set({ identityUnconfirmedAt: null, identityBookedAs: null })
      .where(eq(bookings.id, held.bookingId));
    expect(await applyPaidRentalKindsToFit(db, { shopId, bookingId: held.bookingId })).toBe(true);
    // The checkout's own rule: every piece is the selection, sizes untouched.
    expect(await getRentalFit(db, shopId, held.personId)).toMatchObject({
      rentsBcd: false,
      rentsRegulator: true,
      rentsDiveComputer: true,
      rentsWetsuit: false,
      bcdSize: "M",
    });
  });
});

/**
 * A booked diver with a fit and a verified nitrox card on file. With
 * `bookedAs`, the seat is held: the booking's identity is unconfirmed and it
 * was booked under that other name.
 */
async function heldSeatOnFittedNitroxDiver(
  db: AppDb,
  shopId: string,
  tripId: string,
  fullName: string,
  bookedAs: string | null,
) {
  const visitor = await bookVisitor(db, shopId, tripId, fullName);
  await recordRentalFit(db, baseFitInput(shopId, visitor.personId));
  const cert = await createNitroxCertification(db, {
    shopId,
    personId: visitor.personId,
    agency: "padi",
    identifier: `NX-${fullName.replace(/\s+/g, "-")}`,
  });
  if (!cert) throw new Error("cert insert failed");
  await reviewNitroxCertification(db, { shopId, certificationId: cert.id, status: "verified" });
  if (bookedAs) {
    await db
      .update(bookings)
      .set({
        identityUnconfirmedAt: new Date("2026-09-01T12:00:00Z"),
        identityBookedAs: bookedAs,
      })
      .where(eq(bookings.id, visitor.bookingId));
  }
  return visitor;
}

describe("rentalFitByBooking", () => {
  it("keys fits by booking id for the trip's active roster", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId, personId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await recordRentalFit(db, baseFitInput(shopId, personId));

    const map = await rentalFitByBooking(db, shopId, tripId);
    expect(map.get(bookingId)).toMatchObject({ bcdSize: "M" });
  });

  it("maps a booking with no fit on file to null, not a missing entry", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");

    const map = await rentalFitByBooking(db, shopId, tripId);
    expect(map.has(bookingId)).toBe(true);
    expect(map.get(bookingId)).toBeNull();
  });

  it("excludes canceled bookings from the map", async () => {
    const { db, shopId, tripId } = await context();
    const { bookingId } = await bookVisitor(db, shopId, tripId, "Nora Quinn");
    await cancelBooking(db, shopId, bookingId);

    const map = await rentalFitByBooking(db, shopId, tripId);
    expect(map.has(bookingId)).toBe(false);
  });
});

/**
 * The stored row and the completeness rule, together — `recordRentalFit` writes
 * a fit, `rentalFitCompleteness` reads it, and the answer has to survive the
 * trip through the database. The reported bug lived exactly here: a row
 * existed, so every surface said "Saved", while the sizes the diver would be
 * handed gear against were blank.
 */
describe("rental fit completeness over a stored profile", () => {
  it("calls a saved fit with a missing size incomplete, and names the piece", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Partial Pat");

    // Rents a BCD, and the only size anybody typed is a fin size.
    await recordRentalFit(db, {
      shopId,
      personId,
      rentsBcd: true,
      rentsRegulator: false,
      rentsWetsuit: false,
      rentsMask: false,
      rentsFins: false,
      rentsWeights: false,
      rentsDiveComputer: false,
      rentsGopro: false,
      rentsDrysuit: false,
      rentsHood: false,
      rentsGloves: false,
      rentsTorch: false,
      rentsSmb: false,
      finSize: fitSize.parse("M"),
    });

    const stored = await getRentalFit(db, shopId, personId);
    expect(stored).not.toBeNull();
    expect(rentalFitCompleteness(stored)).toEqual({ state: "incomplete", missing: ["bcd"] });
  });

  it("turns complete once the missing size is filled in", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Filled Fern");

    await recordRentalFit(db, baseFitInput(shopId, personId));
    expect(rentalFitCompleteness(await getRentalFit(db, shopId, personId))).toEqual({
      state: "complete",
    });

    // Staff blank the BCD size — the row is still there, the fit is not done.
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), bcdSize: fitSize.parse("") });
    expect(rentalFitCompleteness(await getRentalFit(db, shopId, personId))).toEqual({
      state: "incomplete",
      missing: ["bcd"],
    });
  });

  /**
   * **The evening's "Keep it"**: the size a
   * unit actually went out in, written down because a human at the counter
   * already confirmed the swap.
   */
  describe("confirmRentalFitSize", () => {
    it("writes the one size, stamps who confirmed it, and leaves the staff-fit flag alone", async () => {
      const { db, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Hugo Marsh");
      const [staffPerson] = await db
        .select({ id: peopleWithRemoved.id })
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.shopId, shopId))
        .limit(1);
      if (!staffPerson) throw new Error("shop has no people");

      await recordRentalFit(db, baseFitInput(shopId, personId));
      await setNeedsStaffFit(db, { shopId, personId, needed: true, note: "no L in stock" });

      expect(
        await confirmRentalFitSize(db, {
          shopId,
          personId,
          kind: "bcd",
          size: "L",
          confirmedByPersonId: staffPerson.id,
        }),
      ).toBe("saved");

      const fit = await getRentalFit(db, shopId, personId);
      expect(fit?.bcdSize).toBe("L");
      // The other sizes are untouched: this answers one question about one
      // piece of gear.
      expect(fit?.wetsuitSize).toBe("3 mm / M");
      expect(fit?.fitStatedAt).toBeInstanceOf(Date);
      expect(fit?.fitConfirmedAt).toBeInstanceOf(Date);
      expect(fit?.fitConfirmedBy).toBe(staffPerson.id);
      // The piece, not just the clock — the diver's thread names it.
      expect(fit?.fitConfirmedItem).toBe("bcd");
      // **Never cleared here.** A stale flag costs one extra look at the
      // counter; a wrongly-cleared one puts a diver in gear nobody checked.
      expect(fit?.needsStaffFitAt).toBeInstanceOf(Date);
    });

    it("claims only the piece it confirmed when the diver had no fit on file", async () => {
      const { db, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Fresh Fiona");
      const [staffPerson] = await db
        .select({ id: peopleWithRemoved.id })
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.shopId, shopId))
        .limit(1);
      if (!staffPerson) throw new Error("shop has no people");

      // No `recordRentalFit` first: the evening's tap is a door onto this table
      // of its own, and it stamps `fit_stated_at`. Without the all-false
      // baseline the row it creates claimed the five `default(true)` pieces
      // beside the one size a human actually confirmed.
      expect(
        await confirmRentalFitSize(db, {
          shopId,
          personId,
          kind: "bcd",
          size: "L",
          confirmedByPersonId: staffPerson.id,
        }),
      ).toBe("saved");

      const fit = await getRentalFit(db, shopId, personId);
      expect(fit?.bcdSize).toBe("L");
      expect(fit?.fitStatedAt).toBeInstanceOf(Date);
      expect(fit).toMatchObject(NOTHING_RENTED);
    });

    it("refuses a person from another shop, and an empty size", async () => {
      const { db, shopId, tripId } = await context();
      const { personId } = await bookVisitor(db, shopId, tripId, "Elsewhere Elsa");
      const [staffPerson] = await db
        .select({ id: peopleWithRemoved.id })
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.shopId, shopId))
        .limit(1);
      if (!staffPerson) throw new Error("shop has no people");

      expect(
        await confirmRentalFitSize(db, {
          shopId: "00000000-0000-4000-8000-000000000000",
          personId,
          kind: "bcd",
          size: "L",
          confirmedByPersonId: staffPerson.id,
        }),
      ).toBe("unknown_person");
      expect(
        await confirmRentalFitSize(db, {
          shopId,
          personId,
          kind: "bcd",
          size: "  ",
          confirmedByPersonId: staffPerson.id,
        }),
      ).toBe("invalid");
      expect(await getRentalFit(db, shopId, personId)).toBeNull();
    });
  });

  it("keeps 'nobody asked' distinct from 'asked and half blank'", async () => {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, "Unasked Uma");
    expect(rentalFitCompleteness(await getRentalFit(db, shopId, personId))).toEqual({
      state: "not_recorded",
    });
  });
});

/**
 * **The count the rental-catalog page shows** (H-20260916-rental-fit-describe-shop): divers
 * whose fit still asks for a piece the shop has dropped. Visible, never
 * cleared, so it only ever reads.
 */
describe("countFitsAskingForDroppedItems", () => {
  const everything = RENTABLE_ITEMS.map((item) => item.kind);
  const withoutDrysuitOrTorch = everything.filter((kind) => kind !== "drysuit" && kind !== "torch");

  async function fitFor(
    fullName: string,
    overrides: Partial<Parameters<typeof recordRentalFit>[1]>,
  ) {
    const { db, shopId, tripId } = await context();
    const { personId } = await bookVisitor(db, shopId, tripId, fullName);
    await recordRentalFit(db, { ...baseFitInput(shopId, personId), ...overrides });
    return personId;
  }

  it("counts each diver whose fit asks for a dropped piece, once", async () => {
    const { db, shopId } = await context();
    await setShopRentalItems(db, shopId, everything);
    const before = await countFitsAskingForDroppedItems(db, shopId, withoutDrysuitOrTorch);

    await fitFor("Dana Dry", {
      rentsWetsuit: false,
      rentsDrysuit: true,
      drysuitSize: fitSize.parse("ML"),
      rentsTorch: true,
    });
    await fitFor("Wendy Wet", {});

    // Dana asks for two dropped pieces and counts once; Wendy asks for none.
    expect(await countFitsAskingForDroppedItems(db, shopId, withoutDrysuitOrTorch)).toBe(
      before + 1,
    );
  });

  it("is zero when the shop still rents everything", async () => {
    const { db, shopId } = await context();
    await setShopRentalItems(db, shopId, everything);
    await fitFor("Dana Dry", {
      rentsWetsuit: false,
      rentsDrysuit: true,
      drysuitSize: fitSize.parse("ML"),
    });
    expect(await countFitsAskingForDroppedItems(db, shopId, everything)).toBe(0);
  });

  it("does not count a deleted person, and erases nothing", async () => {
    const { db, shopId } = await context();
    await setShopRentalItems(db, shopId, everything);
    const before = await countFitsAskingForDroppedItems(db, shopId, withoutDrysuitOrTorch);
    const personId = await fitFor("Gone Gary", { rentsTorch: true });
    expect(await countFitsAskingForDroppedItems(db, shopId, withoutDrysuitOrTorch)).toBe(
      before + 1,
    );
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, personId));
    expect(await countFitsAskingForDroppedItems(db, shopId, withoutDrysuitOrTorch)).toBe(before);
    const [fit] = await db
      .select({ rentsTorch: rentalFitProfiles.rentsTorch })
      .from(rentalFitProfiles)
      .where(eq(rentalFitProfiles.personId, personId));
    expect(fit?.rentsTorch).toBe(true);
  });

  it("never counts another shop's divers", async () => {
    const { db, shopId } = await context();
    await setShopRentalItems(db, shopId, everything);
    await fitFor("Dana Dry", { rentsTorch: true });
    expect(
      await countFitsAskingForDroppedItems(
        db,
        "00000000-0000-4000-8000-000000000000",
        withoutDrysuitOrTorch,
      ),
    ).toBe(0);
  });
});
