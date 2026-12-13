import { describe, expect, it } from "vitest";
import type { GearItemKind } from "@/lib/gear/gear";
import { buildDivePrepChecklist, type RentalFit, rentalFitLine } from "./dive-prep";
import { diver, fullFit, lineFor, names } from "./dive-prep.test-support";

/**
 * **A shop that drops an item does not get to change what the rest of the list
 * says.**
 *
 * `rents_drysuit` survives the shop unticking drysuit in its catalog, which is
 * correct: the diver stated it, nobody retracted it, and a
 * catalog edit is not the diver speaking. What changes because a rental suit
 * is going out — fins sized up over its vulcanised boot — stops with the
 * catalog entry. What changes because the diver is *in* a drysuit does not:
 * the weight check keys on `divesDry`, the diver's own answer
 * (H-20260916-rental-fit-describe-shop), and a catalog edit says nothing about what they wear.
 *
 * The piece itself stays, marked. A silent filter at the read would be the same
 * failure the writer refuses, one layer down.
 */
describe("a piece the shop stopped renting", () => {
  const drysuitDiver: RentalFit = {
    ...fullFit,
    rentsWetsuit: false,
    rentsDrysuit: true,
    divesDry: true,
    drysuitSize: "ML",
    rentsWeights: true,
    weightPreference: "12 lb with 3 mm suit",
    rentsMask: false,
    rentsFins: true,
    finSize: "US 9",
  };
  /** Everything the fit above asks for, except the suit. */
  const noDrysuits = ["bcd", "regulator", "wetsuit", "fins", "weights"];
  const withDrysuits = [...noDrysuits, "drysuit"];

  it("keeps the drysuit on the list and says the shop no longer rents it", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver })],
      plannedDives: 1,
      offeredKinds: noDrysuits,
    });
    // Still there, still sized: the size is what the conversation with the
    // diver is about, and a line that vanished would tell the packer nothing
    // while the fit behind it still records a suit.
    expect(lineFor(checklist, "drysuit", "ML")).toMatchObject({
      count: 1,
      notOffered: true,
      divers: ["Dry Dana"],
    });
    const pieces = checklist.diverLines[0]?.items ?? [];
    expect(pieces.find((piece) => piece.kind === "drysuit")).toMatchObject({
      size: "ML",
      notOffered: true,
    });
  });

  it("still settles the diver's weighting in the water", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver })],
      plannedDives: 1,
      offeredKinds: noDrysuits,
    });
    // The catalog says what the shop hands over, not what the diver wears.
    // Two reviews read that ambiguity opposite ways until H-20260916-rental-fit-describe-shop gave the suit
    // its own fact: this diver says they dive dry, so their wetsuit number is
    // short by the two to four kilos a drysuit adds, whoever owns the suit.
    // A short number is the diver who cannot hold a safety stop; "settle the
    // lead in the water" is never a wrong instruction for anyone.
    expect(lineFor(checklist, "weights", null)).toMatchObject({
      count: 1,
      drysuitWeightCheck: true,
      divers: ["Dry Dana"],
    });
    expect(checklist.lines.some((line) => line.size === "12 lb with 3 mm suit")).toBe(false);
  });

  it("still sizes the diver's fins over the drysuit boot", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver })],
      plannedDives: 1,
      offeredKinds: noDrysuits,
    });
    // The diver still dives dry, so a boot is still on their foot: the catalog
    // says what the shop hands over, not what the diver wears (H-20260916-rental-fit-describe-shop).
    expect(lineFor(checklist, "fins", "US 9")).toMatchObject({
      count: 1,
      drysuitFinFit: true,
      notOffered: false,
    });
  });

  it("says the same thing on the roll call and the offline manifest", () => {
    // `rentalFitLine` is what the rail reads, and handed the same catalog it
    // cannot contradict the packing list.
    const line = rentalFitLine(drysuitDiver, noDrysuits);
    const items = line.state === "rents" ? line.items : [];
    expect(items.find((item) => item.kind === "weights")).toEqual({
      kind: "weights",
      size: null,
      drysuitWeightCheck: true,
    });
    expect(items.find((item) => item.kind === "fins")).toEqual({
      kind: "fins",
      size: "US 9",
      drysuitFinFit: true,
    });
    // And the suit itself carries the contradiction rather than reading as an
    // ordinary piece to fetch. The rail is where a staffer acts on this line
    //; the packing list already said so and the two disagreed.
    expect(items.find((item) => item.kind === "drysuit")).toEqual({
      kind: "drysuit",
      size: "ML",
      notOffered: true,
    });
  });

  it("leaves the mark off every piece the shop still rents", () => {
    const line = rentalFitLine(drysuitDiver, withDrysuits);
    const items = line.state === "rents" ? line.items : [];
    expect(items.some((item) => item.notOffered)).toBe(false);
    // Absent rather than `false`, so a reader that has never heard of it — the
    // offline manifest snapshot written before this shipped — is unchanged.
    expect(items.find((item) => item.kind === "drysuit")).toEqual({
      kind: "drysuit",
      size: "ML",
    });
  });

  it("marks nothing at all when no catalog was handed over", () => {
    const line = rentalFitLine(drysuitDiver);
    const items = line.state === "rents" ? line.items : [];
    expect(items.some((item) => item.notOffered)).toBe(false);
  });

  it("leaves the fins and the suit alone while the shop still rents drysuits", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver })],
      plannedDives: 1,
      offeredKinds: withDrysuits,
    });
    // The mirror case: only the suit's own mark follows the catalog.
    expect(lineFor(checklist, "weights", null)).toMatchObject({ drysuitWeightCheck: true });
    expect(lineFor(checklist, "fins", "US 9")).toMatchObject({ drysuitFinFit: true });
    expect(lineFor(checklist, "drysuit", "ML")).toMatchObject({ notOffered: false });
  });

  it("leaves all three alone when no catalog was handed over", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver })],
      plannedDives: 1,
    });
    // Over-including is the safe direction for a packing list, and it is what
    // `rentalFitCompleteness` already does with an absent catalog.
    expect(lineFor(checklist, "weights", null)).toMatchObject({ drysuitWeightCheck: true });
    expect(lineFor(checklist, "drysuit", "ML")).toMatchObject({ notOffered: false });
  });

  it("marks a dropped piece that never had a size to show", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Torch Tomas",
          fit: { ...fullFit, rentsTorch: true },
        }),
      ],
      plannedDives: 1,
      offeredKinds: noDrysuits,
    });
    // A torch has no size to carry, so the mark is the only thing the line can
    // say — and without it the row would read as an ordinary piece to pull.
    expect(lineFor(checklist, "torch", null)).toMatchObject({ count: 1, notOffered: true });
    expect(lineFor(checklist, "bcd", "M")).toMatchObject({ notOffered: false });
  });

  it("reads boots off the wetsuit, which is the only entry that exists", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Wet Wanda" })],
      plannedDives: 1,
      offeredKinds: withDrysuits,
    });
    // Boots are not a catalog entry of their own — nothing ticks them, they
    // ride along with the suit — so asking the catalog about `boots` directly
    // would read every shop on earth as having dropped them.
    expect(lineFor(checklist, "boots", "9")).toMatchObject({ notOffered: false });
    // And a shop that drops the suit drops its boots with it.
    const dropped = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Wet Wanda" })],
      plannedDives: 1,
      offeredKinds: ["bcd", "regulator", "fins", "weights"],
    });
    expect(lineFor(dropped, "boots", "9")).toMatchObject({ notOffered: true });
    expect(lineFor(dropped, "wetsuit", "5mm M")).toMatchObject({ notOffered: true });
  });

  /**
   * H-20260916-rental-fit-describe-shop: a booking that already holds a unit of the dropped
   * kind on the gear register is not told the shop no longer rents it. One
   * rule in `rentalFitLine`/`buildDivePrepChecklist`, so the prep list and the
   * manifest rail cannot disagree. Over-marking stays the safe direction for
   * everything else.
   */
  describe("a piece this booking already holds", () => {
    it("drops the mark on the rail when the booking holds a live drysuit reservation", () => {
      const line = rentalFitLine(drysuitDiver, noDrysuits, undefined, ["drysuit"]);
      const items = line.state === "rents" ? line.items : [];
      expect(items.find((item) => item.kind === "drysuit")).toEqual({
        kind: "drysuit",
        size: "ML",
      });
    });

    it("drops the mark on the packing list for the holder only, in a row of its own", () => {
      const checklist = buildDivePrepChecklist({
        divers: [
          diver({
            bookingId: "b1",
            fullName: "Held Hana",
            fit: drysuitDiver,
            heldGearKinds: ["drysuit"],
          }),
          diver({ bookingId: "b2", fullName: "Asked Ari", fit: drysuitDiver }),
        ],
        plannedDives: 1,
        offeredKinds: noDrysuits,
      });
      const suits = checklist.lines.filter((line) => line.kind === "drysuit" && line.size === "ML");
      // Same size, two jobs: one suit is on its peg with a name on it, the
      // other is a conversation with the diver. One row would say one of them.
      expect(suits).toHaveLength(2);
      expect(names(suits.find((line) => !line.notOffered))).toEqual(["Held Hana"]);
      expect(names(suits.find((line) => line.notOffered))).toEqual(["Asked Ari"]);
      const held = checklist.diverLines.find((row) => row.bookingId === "b1")?.items ?? [];
      expect(held.find((piece) => piece.kind === "drysuit")?.notOffered).toBe(false);
    });

    it("keeps the mark when the booking holds nothing", () => {
      for (const heldGearKinds of [undefined, []]) {
        const line = rentalFitLine(drysuitDiver, noDrysuits, undefined, heldGearKinds);
        const items = line.state === "rents" ? line.items : [];
        expect(items.find((item) => item.kind === "drysuit")?.notOffered).toBe(true);
      }
    });

    it("keeps the mark when the booking holds some other kind", () => {
      // A held regulator says nothing about the suit.
      const line = rentalFitLine(drysuitDiver, noDrysuits, undefined, ["regulator", "bcd"]);
      const items = line.state === "rents" ? line.items : [];
      expect(items.find((item) => item.kind === "drysuit")?.notOffered).toBe(true);
    });

    it("counts fins as held independently of a mask", () => {
      const fit: RentalFit = { ...fullFit, rentsFins: true, finSize: "US 9" };
      const catalog = ["bcd", "regulator", "wetsuit", "weights"];
      const marked = (held: GearItemKind[]) => {
        const line = rentalFitLine(fit, catalog, undefined, held);
        const items = line.state === "rents" ? line.items : [];
        return items.find((item) => item.kind === "fins")?.notOffered === true;
      };
      expect(marked(["fins"])).toBe(false);
      expect(marked(["mask"])).toBe(true);
      expect(marked(["mask", "fins"])).toBe(false);
    });

    it("does not let a held wetsuit vouch for boots nobody reserved", () => {
      const dropped = ["bcd", "regulator", "fins", "weights"];
      const checklist = buildDivePrepChecklist({
        divers: [diver({ bookingId: "b1", fullName: "Wet Wanda", heldGearKinds: ["wetsuit"] })],
        plannedDives: 1,
        offeredKinds: dropped,
      });
      expect(lineFor(checklist, "wetsuit", "5mm M")).toMatchObject({ notOffered: false });
      expect(lineFor(checklist, "boots", "9")).toMatchObject({ notOffered: true });
    });

    it("drops the mark on a held seat's paid piece the booking holds a unit of", () => {
      const checklist = buildDivePrepChecklist({
        divers: [
          diver({
            bookingId: "b1",
            fullName: "Held Seat",
            identityHeld: true,
            paidRentalKinds: ["drysuit", "torch"],
            heldGearKinds: ["drysuit"],
          }),
        ],
        plannedDives: 1,
        offeredKinds: noDrysuits,
      });
      const items = checklist.diverLines[0]?.items ?? [];
      expect(items.find((piece) => piece.kind === "drysuit")?.notOffered).toBe(false);
      // Paid for and not reserved: money taken is not a unit on a peg, so the
      // mark stays and the refund conversation still starts here.
      expect(items.find((piece) => piece.kind === "torch")?.notOffered).toBe(true);
    });

    it("changes nothing when no catalog was handed over", () => {
      const line = rentalFitLine(drysuitDiver, undefined, undefined, ["drysuit"]);
      const items = line.state === "rents" ? line.items : [];
      expect(items.some((item) => item.notOffered)).toBe(false);
    });
  });
});
