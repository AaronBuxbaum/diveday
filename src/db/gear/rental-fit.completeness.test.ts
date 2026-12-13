import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { peopleWithRemoved, rentalFitProfiles } from "@/db/schema";
import { setShopRentalItems } from "@/db/shop-setup/shops.test-support";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { rentalFitSizeText as fitSize } from "@/lib/gear/rental-fit-text";
import { NOTHING_RENTED, RENTABLE_ITEMS, rentalFitCompleteness } from "@/lib/gear/rentals";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  confirmRentalFitSize,
  countFitsAskingForDroppedItems,
  getRentalFit,
  recordRentalFit,
  setNeedsStaffFit,
} from "./rental-fit";
import { baseFitInput, bookVisitor } from "./rental-fit.test-support";

async function context() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id);
  const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
  if (!open) throw new Error("open trip missing");
  return { db, shop, shopId: shop.id, tripId: open.id };
}

const ctx = fileScopedShopContext();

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
