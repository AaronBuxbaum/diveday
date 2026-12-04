import { describe, expect, it } from "vitest";
import {
  chargedRentalKinds,
  checkoutRentableItems,
  DEFAULT_SHOP_RENTAL_ITEMS,
  EMPTY_RENTAL_PRICING,
  hasAnyRentalPricing,
  NOTHING_RENTED,
  nitroxAvailableOn,
  nitroxCardWanted,
  offeredRentableItems,
  offeredRentalFitFields,
  quoteRentalFit,
  RENTABLE_ITEMS,
  RENTAL_FIT_TEXT_LIMITS,
  type RentableItemKind,
  type RentalFitField,
  type RentalFitSizes,
  type RentalPricing,
  rentalFitCompleteness,
  SCUBA_UNIT_PRESET,
  SHOP_CATALOG_ITEMS,
  SIZED_RENTAL_FIT_COLUMN,
  SIZED_RENTAL_KINDS,
  shopOffersNitrox,
  sizedRentalKindOfGearKind,
  sizeForRentalItem,
  toIncludedRentalKinds,
  toRentableKinds,
} from "./rentals";

const PRICING: RentalPricing = {
  setCents: 4500,
  perItemCents: {
    bcd: 1500,
    regulator: 1500,
    wetsuit: 1200,
    fins: 800,
    weights: 500,
    dive_computer: 1000,
    gopro: 2000,
  },
  nitroxCents: 1000,
};

// A shop that stocks the whole catalog, so set eligibility turns only on what
// the diver picks. Tests that need a shop without the computer pass their own.
const ALL_OFFERED = [
  "bcd",
  "regulator",
  "wetsuit",
  "fins",
  "weights",
  "dive_computer",
  "gopro",
] as const;

describe("rentable items", () => {
  it("defaults a new shop to the core gear including the dive computer, not the GoPro", () => {
    expect(DEFAULT_SHOP_RENTAL_ITEMS).toEqual([
      "bcd",
      "regulator",
      "wetsuit",
      "mask",
      "fins",
      "weights",
      "dive_computer",
    ]);
    // The dive computer is now part of the default kit; only the GoPro is opt-in.
    expect(DEFAULT_SHOP_RENTAL_ITEMS).toContain("dive_computer");
    expect(RENTABLE_ITEMS.map((item) => item.kind)).toContain("gopro");
    expect(DEFAULT_SHOP_RENTAL_ITEMS).not.toContain("gopro");
  });

  it("quotes a mask and fins independently without selling the other piece", () => {
    const pricing: RentalPricing = {
      setCents: null,
      perItemCents: { mask: 400, fins: 600 },
      nitroxCents: null,
    };
    expect(
      quoteRentalFit(pricing, {
        rentedKinds: ["mask"],
        offeredKinds: ["mask", "fins"],
        wantsNitrox: false,
        plannedDives: 1,
      }).subtotalCents,
    ).toBe(400);
    expect(
      quoteRentalFit(pricing, {
        rentedKinds: ["fins"],
        offeredKinds: ["mask", "fins"],
        wantsNitrox: false,
        plannedDives: 1,
      }).subtotalCents,
    ).toBe(600);
  });

  it("narrows stored/form values to known kinds, dropping junk and dupes", () => {
    expect(toRentableKinds(["bcd", "gopro", "nonsense", "bcd", "boots"])).toEqual(["bcd", "gopro"]);
  });

  it("offers items in canonical order regardless of the stored order", () => {
    const offered = offeredRentableItems(["gopro", "bcd", "wetsuit"]);
    expect(offered.map((item) => item.kind)).toEqual(["bcd", "wetsuit", "gopro"]);
  });

  it("offers nothing when the catalog is empty", () => {
    expect(offeredRentableItems([])).toEqual([]);
  });
});

/**
 * **What the booking form may charge for** (issue #2795). A course whose fee
 * includes the gear puts no rental on the card at booking: its scuba unit is
 * the fee's, and its sizes and the suit are asked on `/ready`. The booking form
 * and `bookSpot` both read this list, so neither can offer what the other
 * would refuse.
 */
describe("checkoutRentableItems", () => {
  const catalog = ["bcd", "regulator", "wetsuit", "fins", "weights", "gopro", "nitrox"];

  it("offers the shop's whole rental catalog on an ordinary charter", () => {
    expect(checkoutRentableItems(catalog, null)).toEqual(offeredRentableItems(catalog));
  });

  it("offers the whole catalog on a course whose fee includes no gear", () => {
    expect(checkoutRentableItems(catalog, { includedRentalKinds: [] })).toEqual(
      offeredRentableItems(catalog),
    );
  });

  it("offers nothing to rent on a course whose fee includes any gear", () => {
    expect(checkoutRentableItems(catalog, { includedRentalKinds: ["bcd", "regulator"] })).toEqual(
      [],
    );
    expect(checkoutRentableItems(catalog, { includedRentalKinds: ["wetsuit"] })).toEqual([]);
  });
});

/**
 * **What a course's fee includes** (issue #2796): a set of rental kinds, the
 * scuba unit by default. `/ready`'s sizes form asks about everything the shop
 * rents (the fee's kinds with no price, the rest at the shop's price), except
 * the mask and fins the fee leaves out: personal gear, the student's to bring.
 */
describe("a course's included rental kinds", () => {
  const catalog = [...RENTABLE_ITEMS.map((item) => item.kind), "nitrox"];
  const kinds = (included: RentableItemKind[]) =>
    offeredRentableItems(catalog, included).map((item) => item.kind);
  const everythingBut = (...left: RentableItemKind[]) =>
    RENTABLE_ITEMS.map((item) => item.kind).filter((kind) => !left.includes(kind));

  it("presets to the scuba unit, which is BCD, regulator and weights", () => {
    expect(SCUBA_UNIT_PRESET).toEqual(["bcd", "regulator", "weights"]);
  });

  it("leaves mask and fins to a scuba-unit student, and still sizes a cold-water hood and gloves", () => {
    expect(kinds([...SCUBA_UNIT_PRESET])).toEqual(everythingBut("mask", "fins"));
    expect(kinds([...SCUBA_UNIT_PRESET])).toEqual(expect.arrayContaining(["hood", "gloves"]));
  });

  it("asks about every kind the fee includes, mask and fins among them", () => {
    expect(kinds(["bcd", "regulator", "weights", "wetsuit", "mask", "fins"])).toEqual(
      everythingBut(),
    );
  });

  it("still offers the scuba unit, at the shop's price, when the fee includes only the suit", () => {
    expect(kinds(["wetsuit"])).toEqual(everythingBut("mask", "fins"));
  });

  it("never offers what the shop does not rent, whatever the course includes", () => {
    expect(offeredRentableItems(["bcd", "weights"], ["bcd", "regulator", "mask"])).toEqual(
      offeredRentableItems(["bcd", "weights"]),
    );
  });

  it("offers the whole catalog when the fee includes nothing", () => {
    expect(offeredRentableItems(catalog, [])).toEqual(offeredRentableItems(catalog));
  });

  it("narrows posted or stored values to rental kinds, in catalog order, without nitrox", () => {
    expect(toIncludedRentalKinds(["fins", "nitrox", "bcd", "boots", "fins", 7])).toEqual([
      "bcd",
      "fins",
    ]);
  });

  it("charges only for the kinds the fee leaves out", () => {
    expect(chargedRentalKinds(["bcd", "wetsuit", "regulator"], ["bcd", "regulator"])).toEqual([
      "wetsuit",
    ]);
  });
});

describe("nitrox catalog", () => {
  it("defaults a new shop to not filling nitrox", () => {
    expect(DEFAULT_SHOP_RENTAL_ITEMS).not.toContain("nitrox");
  });

  it("lists nitrox in the shop settings catalog but not the rental-fit gear list", () => {
    expect(SHOP_CATALOG_ITEMS.map((item) => item.kind)).toContain("nitrox");
    expect(RENTABLE_ITEMS.map((item) => item.kind)).not.toContain("nitrox");
  });

  it("keeps nitrox out of the rental-fit gear checklist even when a shop offers it", () => {
    expect(offeredRentableItems(["bcd", "nitrox"]).map((item) => item.kind)).toEqual(["bcd"]);
  });

  it("round-trips nitrox through the stored catalog", () => {
    expect(toRentableKinds(["bcd", "nitrox"])).toEqual(["bcd", "nitrox"]);
  });

  it("reports whether a shop's catalog includes nitrox", () => {
    expect(shopOffersNitrox(["bcd", "nitrox"])).toBe(true);
    expect(shopOffersNitrox(["bcd"])).toBe(false);
    expect(shopOffersNitrox([])).toBe(false);
  });

  it("needs both the shop's fills and the course's permission", () => {
    const fills = ["bcd", "nitrox"];
    // An ordinary charter has no course to ask, so the shop's answer stands —
    // exactly what this gate was before courses got a say.
    expect(nitroxAvailableOn(fills, null)).toBe(true);
    expect(nitroxAvailableOn(fills, undefined)).toBe(true);
    // A course taught on air closes the box at a shop that fills nitrox all
    // day: an Open Water class is the case this exists for.
    expect(nitroxAvailableOn(fills, { nitroxCompatible: false })).toBe(false);
    expect(nitroxAvailableOn(fills, { nitroxCompatible: true })).toBe(true);
  });

  it("never opens on a course's say-so alone", () => {
    // A shop that does not fill nitrox cannot be talked into it by a catalog
    // row — the two gates are an AND in that direction too.
    expect(nitroxAvailableOn(["bcd"], { nitroxCompatible: true })).toBe(false);
    expect(nitroxAvailableOn([], null)).toBe(false);
  });
});

/**
 * The rule `/ready` reads twice — once to render the card disclosure in its
 * certification checklist, once (through one boolean prop) to lock the rental
 * form's request box. It lives here so those two can never answer it
 * differently.
 */
describe("nitroxCardWanted", () => {
  const noCard = { verified: false, onFile: false };

  it("asks a diver with no card on a departure the shop can fill", () => {
    expect(nitroxCardWanted(["bcd", "nitrox"], null, noCard)).toBe(true);
    expect(nitroxCardWanted(["bcd", "nitrox"], { nitroxCompatible: true }, noCard)).toBe(true);
  });

  it("inherits both halves of the availability gate", () => {
    // Nothing to ask for where nothing can be filled: a shop off the gas, and
    // a course taught on air at a shop that fills it all day.
    expect(nitroxCardWanted(["bcd"], null, noCard)).toBe(false);
    expect(nitroxCardWanted(["bcd", "nitrox"], { nitroxCompatible: false }, noCard)).toBe(false);
  });

  it("stops asking once a card is on file, sighted or not", () => {
    // `onFile` is the half that matters here. A card the diver typed lands
    // `pending`, and re-showing the same empty boxes after they saved it is
    // the ask-and-discard failure ADR 20260814-self-declared-cards names.
    const fills = ["bcd", "nitrox"];
    expect(nitroxCardWanted(fills, null, { verified: false, onFile: true })).toBe(false);
    expect(nitroxCardWanted(fills, null, { verified: true, onFile: false })).toBe(false);
    expect(nitroxCardWanted(fills, null, { verified: true, onFile: true })).toBe(false);
  });
});

describe("rental pricing", () => {
  it("treats an all-empty price list as unpriced", () => {
    expect(hasAnyRentalPricing(EMPTY_RENTAL_PRICING)).toBe(false);
    expect(hasAnyRentalPricing({ ...EMPTY_RENTAL_PRICING, setCents: 4500 })).toBe(true);
    expect(hasAnyRentalPricing({ ...EMPTY_RENTAL_PRICING, perItemCents: { gopro: 2000 } })).toBe(
      true,
    );
  });

  it("bills all six core items, including the dive computer, at the set price", () => {
    const quote = quoteRentalFit(PRICING, {
      rentedKinds: ["bcd", "regulator", "wetsuit", "fins", "weights", "dive_computer"],
      offeredKinds: ALL_OFFERED,
      wantsNitrox: false,
      plannedDives: 2,
    });
    // The dive computer is part of the set, so a full set is a single line.
    expect(quote.lines).toEqual([{ kind: "set", cents: 4500 }]);
    expect(quote.subtotalCents).toBe(4500);
    expect(quote.unpricedKinds).toEqual([]);
  });

  it("keeps the set discount when the diver skips the offered computer, since it's cheaper", () => {
    const quote = quoteRentalFit(PRICING, {
      rentedKinds: ["bcd", "regulator", "wetsuit", "fins", "weights"],
      offeredKinds: ALL_OFFERED,
      wantsNitrox: false,
      plannedDives: 2,
    });
    // Five core pieces individually (1500+1500+1200+800+500=5500) cost more than
    // the 4500 set price, so a diver bringing their own computer is quoted the
    // cheaper set price rather than losing the discount (H-20260724-initial-gear-policy-sizing, HD-9).
    expect(quote.lines).toEqual([{ kind: "set", cents: 4500 }]);
    expect(quote.subtotalCents).toBe(4500);
  });

  it("reports the piece-by-piece price the set beat, so a surface can strike it through", () => {
    const quote = quoteRentalFit(PRICING, {
      rentedKinds: ["bcd", "regulator", "wetsuit", "fins", "weights", "dive_computer"],
      offeredKinds: ALL_OFFERED,
      wantsNitrox: true,
      plannedDives: 2,
    });
    // Pieces: 1500+1500+1200+800+500+1000 = 6500, plus 1000 × 2 dives of nitrox.
    expect(quote.listSubtotalCents).toBe(6500 + 2000);
    expect(quote.subtotalCents).toBe(4500 + 2000);
    // Nitrox is never part of the set, so the saving is the gear discount alone.
    expect(quote.setSavingsCents).toBe(6500 - 4500);
  });

  it("reports no saving when the pieces were already the cheaper answer", () => {
    const quote = quoteRentalFit(PRICING, {
      rentedKinds: ["bcd", "wetsuit"],
      offeredKinds: ALL_OFFERED,
      wantsNitrox: false,
      plannedDives: 2,
    });
    expect(quote.listSubtotalCents).toBe(quote.subtotalCents);
    expect(quote.setSavingsCents).toBe(0);
  });

  it("never claims a saving against a piece the shop hasn't priced", () => {
    const quote = quoteRentalFit(
      { ...PRICING, perItemCents: { ...PRICING.perItemCents, weights: undefined } },
      {
        rentedKinds: ["bcd", "regulator", "wetsuit", "fins", "weights", "dive_computer"],
        offeredKinds: ALL_OFFERED,
        wantsNitrox: false,
        plannedDives: 2,
      },
    );
    // One core piece is unpriced, so the set/per-piece comparison can't run —
    // and with no set line there is nothing to strike through.
    expect(quote.unpricedKinds).toEqual(["weights"]);
    expect(quote.setSavingsCents).toBe(0);
    expect(quote.listSubtotalCents).toBe(quote.subtotalCents);
  });

  it("bills per piece when the partial pick is already cheaper than the set", () => {
    const quote = quoteRentalFit(PRICING, {
      rentedKinds: ["bcd", "wetsuit"],
      offeredKinds: ALL_OFFERED,
      wantsNitrox: false,
      plannedDives: 2,
    });
    // 1500 + 1200 = 2700, cheaper than the 4500 set, so per-piece wins outright.
    expect(quote.lines.map((line) => line.kind)).toEqual(["bcd", "wetsuit"]);
    expect(quote.subtotalCents).toBe(1500 + 1200);
  });

  it("still reaches the set with five core items when the shop doesn't stock a computer", () => {
    const quote = quoteRentalFit(PRICING, {
      rentedKinds: ["bcd", "regulator", "wetsuit", "fins", "weights"],
      // Catalog without a dive computer: the set is the core this shop offers.
      offeredKinds: ["bcd", "regulator", "wetsuit", "fins", "weights", "gopro"],
      wantsNitrox: false,
      plannedDives: 2,
    });
    expect(quote.lines).toEqual([{ kind: "set", cents: 4500 }]);
    expect(quote.subtotalCents).toBe(4500);
  });

  it("adds add-ons and per-dive nitrox on top of the set", () => {
    const quote = quoteRentalFit(PRICING, {
      rentedKinds: ["bcd", "regulator", "wetsuit", "fins", "weights", "dive_computer", "gopro"],
      offeredKinds: ALL_OFFERED,
      wantsNitrox: true,
      plannedDives: 3,
    });
    // The dive computer is part of the set; only the GoPro and nitrox are separate.
    expect(quote.lines.map((line) => line.kind)).toEqual(["set", "gopro", "nitrox"]);
    // set 4500 + gopro 2000 + nitrox 1000 × 3 dives
    expect(quote.subtotalCents).toBe(4500 + 2000 + 3000);
  });

  it("bills the kit a dive calls for beside the set, and reports one the shop has not priced", () => {
    const quote = quoteRentalFit(
      { ...PRICING, perItemCents: { ...PRICING.perItemCents, drysuit: 3500, torch: 600 } },
      {
        rentedKinds: ["bcd", "drysuit", "torch", "hood"],
        offeredKinds: [...ALL_OFFERED, "drysuit", "hood", "torch"],
        wantsNitrox: false,
        plannedDives: 2,
      },
    );
    // A priced drysuit and torch are lines of their own, never folded into the
    // set; an unpriced hood is named, so the quote is not silently short.
    expect(quote.lines).toEqual([
      { kind: "bcd", cents: 1500 },
      { kind: "drysuit", cents: 3500 },
      { kind: "torch", cents: 600 },
    ]);
    expect(quote.subtotalCents).toBe(1500 + 3500 + 600);
    expect(quote.listSubtotalCents).toBe(quote.subtotalCents);
    expect(quote.unpricedKinds).toEqual(["hood"]);
  });

  it("falls back to per-piece when the shop has no set price", () => {
    const quote = quoteRentalFit(
      { ...PRICING, setCents: null },
      {
        rentedKinds: ["bcd", "regulator", "wetsuit", "fins", "weights", "dive_computer"],
        offeredKinds: ALL_OFFERED,
        wantsNitrox: false,
        plannedDives: 1,
      },
    );
    expect(quote.lines.map((line) => line.kind)).toEqual([
      "bcd",
      "regulator",
      "wetsuit",
      "fins",
      "weights",
      "dive_computer",
    ]);
    expect(quote.subtotalCents).toBe(1500 + 1500 + 1200 + 800 + 500 + 1000);
  });

  it("reports chosen gear the shop hasn't priced instead of quoting it low", () => {
    const quote = quoteRentalFit(
      { setCents: null, perItemCents: { bcd: 1500 }, nitroxCents: null },
      {
        rentedKinds: ["bcd", "wetsuit"],
        offeredKinds: ALL_OFFERED,
        wantsNitrox: true,
        plannedDives: 2,
      },
    );
    expect(quote.subtotalCents).toBe(1500);
    expect(quote.unpricedKinds).toEqual(["wetsuit"]);
    // Nitrox wanted but unpriced → no nitrox line, and it isn't a "gear" unpriced kind.
    expect(quote.lines.some((line) => line.kind === "nitrox")).toBe(false);
  });
});

/**
 * A fit is a *size record*, so "is it complete?" is a question about each item
 * the diver rents — not about whether a row exists. The bug this describes:
 * a diver who ticked BCD, wetsuit and weights and typed one fin size read as
 * a saved, complete fit, while three of the four things they'd be handed on
 * the dock had no size against them.
 */
describe("rentalFitCompleteness", () => {
  const OWN_KIT: RentalFitSizes = {
    rentsBcd: false,
    rentsWetsuit: false,
    rentsMask: false,
    rentsFins: false,
    rentsWeights: false,
    rentsDrysuit: false,
    rentsHood: false,
    rentsGloves: false,
    bcdSize: null,
    wetsuitSize: null,
    drysuitSize: null,
    hoodSize: null,
    gloveSize: null,
    bootSize: null,
    finSize: null,
    weightPreference: null,
  };

  it("asks a hood and gloves for their own sizes, each on its own (H-20261007-hood-glove-sizes)", () => {
    // A warm-water diver takes gloves and no hood: only the gloves need a size.
    expect(rentalFitCompleteness({ ...OWN_KIT, rentsGloves: true })).toEqual({
      state: "incomplete",
      missing: ["gloves"],
    });
    expect(
      rentalFitCompleteness({ ...OWN_KIT, rentsHood: true, rentsGloves: true, gloveSize: "L" }),
    ).toEqual({ state: "incomplete", missing: ["hood"] });
    expect(
      rentalFitCompleteness({
        ...OWN_KIT,
        rentsHood: true,
        rentsGloves: true,
        hoodSize: "M, 5 mm",
        gloveSize: "L",
      }),
    ).toEqual({ state: "complete" });
    // A shop that has stopped renting hoods is not nagged for a hood size.
    expect(rentalFitCompleteness({ ...OWN_KIT, rentsHood: true }, ["bcd"])).toEqual({
      state: "complete",
    });
    expect(sizeForRentalItem({ ...OWN_KIT, rentsHood: true, hoodSize: " M, 5 mm " }, "hood")).toBe(
      "M, 5 mm",
    );
  });

  it("treats no fit on file as its own state, never as incomplete", () => {
    expect(rentalFitCompleteness(null)).toEqual({ state: "not_recorded" });
    expect(rentalFitCompleteness(undefined)).toEqual({ state: "not_recorded" });
  });

  it("asks a snorkeler for the surface kit only, and a rider for nothing", () => {
    // Regression (PR #2224 follow-up): the trip pulse and Today counted a rider
    // with no fit, and a snorkeler with no BCD size, as missing rental sizes.
    const scuba = { ...OWN_KIT, rentsBcd: true, rentsWeights: true, finSize: "M" };
    expect(rentalFitCompleteness(scuba, undefined, "snorkeler")).toEqual({ state: "complete" });
    expect(rentalFitCompleteness({ ...scuba, rentsWetsuit: true }, undefined, "snorkeler")).toEqual(
      { state: "incomplete", missing: ["wetsuit", "boots"] },
    );
    expect(rentalFitCompleteness(scuba, undefined, "diver")).toEqual({
      state: "incomplete",
      missing: ["bcd", "weights"],
    });
    expect(rentalFitCompleteness(null, undefined, "rider")).toEqual({ state: "complete" });
    expect(rentalFitCompleteness(scuba, undefined, "rider")).toEqual({ state: "complete" });
  });

  it("counts a diver who rents nothing as complete — own kit is an answer", () => {
    expect(rentalFitCompleteness(OWN_KIT)).toEqual({ state: "complete" });
  });

  it("is incomplete when a rented item has no size, even with another size on file", () => {
    // The reported case: BCD ticked, only a fin size typed.
    expect(rentalFitCompleteness({ ...OWN_KIT, rentsBcd: true, finSize: "M" })).toEqual({
      state: "incomplete",
      missing: ["bcd"],
    });
  });

  it("names every missing piece, in canonical order", () => {
    expect(
      rentalFitCompleteness({
        ...OWN_KIT,
        rentsBcd: true,
        rentsWetsuit: true,
        rentsMask: false,
        rentsFins: true,
        rentsWeights: true,
      }),
    ).toEqual({
      state: "incomplete",
      missing: ["bcd", "wetsuit", "boots", "fins", "weights"],
    });
  });

  it("is complete once every rented item has its size", () => {
    expect(
      rentalFitCompleteness({
        ...OWN_KIT,
        rentsBcd: true,
        rentsWetsuit: true,
        rentsMask: false,
        rentsFins: true,
        rentsWeights: true,
        bcdSize: "M",
        wetsuitSize: "3 mm / M",
        finSize: "9",
        bootSize: "9",
        weightPreference: "12 lbs",
      }),
    ).toEqual({ state: "complete" });
  });

  it("requires the size for each rented piece and recalls them independently", () => {
    const fit = {
      ...OWN_KIT,
      rentsWetsuit: true,
      rentsFins: true,
      wetsuitSize: "M",
      bootSize: "EU 39",
      finSize: "XL",
    };
    expect(rentalFitCompleteness(fit)).toEqual({ state: "complete" });
    expect(sizeForRentalItem(fit, "boots")).toBe("EU 39");
    expect(sizeForRentalItem(fit, "fins")).toBe("XL");
    expect(rentalFitCompleteness({ ...fit, finSize: null })).toEqual({
      state: "incomplete",
      missing: ["fins"],
    });
    expect(rentalFitCompleteness({ ...fit, bootSize: null })).toEqual({
      state: "incomplete",
      missing: ["boots"],
    });
  });

  it("reads a blank or whitespace size as no size at all", () => {
    expect(rentalFitCompleteness({ ...OWN_KIT, rentsBcd: true, bcdSize: "   " })).toEqual({
      state: "incomplete",
      missing: ["bcd"],
    });
  });

  it("never asks for a size the one-size gear doesn't have", () => {
    // Regulator, dive computer and GoPro have no size column, so a diver who
    // rents only those has told the shop everything there is to tell.
    expect(
      rentalFitCompleteness({
        ...OWN_KIT,
        // Deliberately shaped like a stored row that also carries the
        // sizeless toggles — they must not reach the answer.
        ...{ rentsRegulator: true, rentsDiveComputer: true, rentsGopro: true },
      } as RentalFitSizes),
    ).toEqual({ state: "complete" });
  });

  it("stops asking for a size once the shop drops that item from its catalog", () => {
    const rentsBcd = { ...OWN_KIT, rentsBcd: true, rentsWeights: true, weightPreference: "12 lbs" };
    expect(rentalFitCompleteness(rentsBcd, ["bcd", "weights"])).toEqual({
      state: "incomplete",
      missing: ["bcd"],
    });
    // Same fit, a shop that no longer rents BCDs: nothing left to hand over,
    // so nothing left to chase.
    expect(rentalFitCompleteness(rentsBcd, ["weights"])).toEqual({ state: "complete" });
  });

  it("counts every item when no catalog is supplied", () => {
    expect(rentalFitCompleteness({ ...OWN_KIT, rentsWeights: true })).toEqual({
      state: "incomplete",
      missing: ["weights"],
    });
  });
});

describe("offeredRentalFitFields / NOTHING_RENTED", () => {
  it("names only the columns the shop's current catalog can answer", () => {
    // What lets `recordRentalFit` tell a box the diver unticked from a question
    // no form ever put to them (issue #1755). An unchecked HTML checkbox posts
    // nothing, so the post alone cannot separate the two and the catalog has to.
    const fields = offeredRentalFitFields(["wetsuit", "drysuit"]);
    expect([...fields].sort()).toEqual(["rentsDrysuit", "rentsWetsuit"]);
    expect(fields.has("rentsBcd")).toBe(false);
    // A stored catalog holds words from a form and from seed data, so an
    // unknown one answers for nothing rather than throwing.
    expect(offeredRentalFitFields(["not_a_kind"]).size).toBe(0);
    // Nitrox lives in the same stored catalog and has no `rental_fit_profiles`
    // column at all — it must never widen this set.
    expect(offeredRentalFitFields(["nitrox"]).size).toBe(0);
  });

  it("says no to every rentable item, and to exactly those", () => {
    // A brand-new profile starts here, because five of the eleven columns
    // default to **true** in the schema: a column no form asked about must not
    // arrive as six unasked-for pieces on a packing list.
    //
    // **Both sides are checked against a third thing**, spelled by hand, or
    // this assertion cannot fail: `NOTHING_RENTED` is built by mapping
    // `RENTABLE_ITEMS`, so comparing the two compares one list with itself
    // (`security-reviewer`, issue #1754). `RentalFitField` is the union the
    // `rents_*` columns answer to, and `Record<RentalFitField, true>` is the
    // one shape the compiler will not let be short a member — so a twelfth
    // column added to the union without a `RENTABLE_ITEMS` entry is a type
    // error here, rather than a field silently missing from the baseline and
    // arriving at its `default(true)` on every new row.
    const EVERY_RENTAL_FIT_FIELD: Record<RentalFitField, true> = {
      rentsBcd: true,
      rentsRegulator: true,
      rentsWetsuit: true,
      rentsMask: true,
      rentsFins: true,
      rentsWeights: true,
      rentsDiveComputer: true,
      rentsGopro: true,
      rentsDrysuit: true,
      rentsHood: true,
      rentsGloves: true,
      rentsTorch: true,
      rentsSmb: true,
    };
    const everyField = Object.keys(EVERY_RENTAL_FIT_FIELD).sort();
    expect(Object.keys(NOTHING_RENTED).sort()).toEqual(everyField);
    expect(RENTABLE_ITEMS.map((item) => item.field).sort()).toEqual(everyField);
    expect(Object.values(NOTHING_RENTED).every((value) => value === false)).toBe(true);
  });
});

describe("RENTAL_FIT_TEXT_LIMITS", () => {
  it("is the one cap both writers of rental_fit_profiles read", () => {
    // Both schemas must read these: the staff fit editor
    // (`src/app/shop/[shopSlug]/divers/[personId]/fit-actions.ts`) and the diver's
    // gear form (`src/app/(token)/ready/[token]/gear-actions.ts`). Each posts back whatever
    // staff stored, so a tighter cap on either fails `safeParse` on a form
    // where every visible box is right (`?error=fit`).
    //
    // That was live when this was written: `finSize` was 20 on the diver side
    // against 40 staff-side, and `weightPreference` 80 against 120, so a
    // staffer recording a 24-character fin size made that diver's whole gear
    // form unsaveable (issue #1728).
    expect(RENTAL_FIT_TEXT_LIMITS.size).toBe(40);
    expect(RENTAL_FIT_TEXT_LIMITS.weightPreference).toBe(120);
  });
});

/**
 * **What one tracked gear unit teaches the evening** (issue #1174's D14 recall,
 * widened to the drysuit by issue #1724).
 *
 * The mapping had no test of its own, which is how the drysuit stayed out of
 * the recall for a release after `drysuit_size` arrived: every assertion on it
 * was a `src/db/gear/gear.test.ts` integration case that happened to send a BCD.
 */
describe("sizedRentalKindOfGearKind", () => {
  it("maps every register kind that has a size column to learn from", () => {
    expect(sizedRentalKindOfGearKind("bcd")).toBe("bcd");
    expect(sizedRentalKindOfGearKind("wetsuit")).toBe("wetsuit");
    expect(sizedRentalKindOfGearKind("boots")).toBe("boots");
    expect(sizedRentalKindOfGearKind("weights")).toBe("weights");
    // The register splits mask and fins into separate physical units; the fit
    // has one `finSize` for the pair, and the shoe size is the fins' half.
    expect(sizedRentalKindOfGearKind("fins")).toBe("fins");
  });

  it("maps a drysuit unit to the drysuit fit column (issue #1724)", () => {
    // `gear_items.size` is free text for every kind, so a drysuit unit meets
    // `drysuit_size` exactly as loosely as a BCD unit meets `bcd_size`: there
    // is no second scale to reconcile, which is the question the issue held
    // itself open on.
    expect(sizedRentalKindOfGearKind("drysuit")).toBe("drysuit");
    expect(SIZED_RENTAL_FIT_COLUMN.drysuit).toBe("drysuitSize");
  });

  it("stays quiet for a unit with no size a fit could hold", () => {
    // A mask has no size column of its own — the one shoe size answers for
    // boots and fins. The rest simply have nothing to record: a hood, a torch
    // and an SMB are one size off the shelf, and a tank's "AL80" is a cylinder,
    // not a fit.
    for (const kind of [
      "mask",
      "regulator",
      "dive_computer",
      "gopro",
      "tank",
      "torch",
      "dpv",
      "smb",
      "reel",
      "camera",
      "nitrox_analyzer",
      "o2_kit",
      "other",
    ]) {
      expect(sizedRentalKindOfGearKind(kind)).toBeNull();
    }
    // Not a register kind at all, and the signature takes a plain string so
    // this module never loads the register (ADR 20260815-minimal-gear-register).
    expect(sizedRentalKindOfGearKind("")).toBeNull();
  });

  it("teaches a hood and gloves their own columns, now that each has a size (H-20261007-hood-glove-sizes)", () => {
    expect(sizedRentalKindOfGearKind("hood")).toBe("hood");
    expect(sizedRentalKindOfGearKind("gloves")).toBe("gloves");
    expect(SIZED_RENTAL_FIT_COLUMN.hood).toBe("hoodSize");
    expect(SIZED_RENTAL_FIT_COLUMN.gloves).toBe("gloveSize");
  });

  it("never answers with a kind the fit has no column for", () => {
    for (const kind of SIZED_RENTAL_KINDS) {
      expect(SIZED_RENTAL_FIT_COLUMN[kind]).toBeTruthy();
    }
  });
});
