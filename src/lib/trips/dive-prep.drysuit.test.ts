import { describe, expect, it } from "vitest";
import { buildDivePrepChecklist, type RentalFit, rentalFitLine } from "./dive-prep";
import { diver, fullFit, lineFor, names } from "./dive-prep.test-support";

/**
 * **The whole product answer, and the reason these tests are loud.**
 *
 * A drysuit is sized on its own scale and contributes exactly ONE piece. It
 * deliberately does *not* copy `rentsWetsuit`, which pushes a suit *and* a
 * pair of boots from one shoe-size answer: most rental drysuits have their
 * boots vulcanised on, so they leave the wall with the suit and there is
 * nothing separate to pack. A future change that "fixes" the drysuit to match
 * the wetsuit shape arrives at the dock with boots nobody owns, and these
 * tests refuse it.
 *
 * The fleets that stock neoprene-sock suits worn with separate rock boots are
 * served by the size itself rather than by a second piece: `drysuitSize` is
 * free text staff-side and reaches the line verbatim, which the last test here
 * pins.
 */
describe("a drysuit on the prep list (issue 1414)", () => {
  /** Own kit except the drysuit, so only the piece under test is on the list. */
  const drysuitOnly = {
    ...fullFit,
    rentsBcd: false,
    rentsRegulator: false,
    rentsWetsuit: false,
    rentsMask: false,
    rentsFins: false,
    rentsWeights: false,
    rentsDrysuit: true,
    drysuitSize: "ML",
    divesDry: true,
  };

  it("packs one drysuit at its own size and no boots beside it", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitOnly })],
      plannedDives: 1,
    });
    expect(checklist.lines.map((line) => [line.kind, line.size])).toEqual([["drysuit", "ML"]]);
  });

  it("still packs a wetsuit renter's boots — the two shapes stay different", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Wet Wanda",
          fit: { ...drysuitOnly, rentsDrysuit: false, divesDry: false, rentsWetsuit: true },
        }),
      ],
      plannedDives: 1,
    });
    expect(checklist.lines.map((line) => [line.kind, line.size])).toEqual([
      ["wetsuit", "5mm M"],
      ["boots", "9"],
    ]);
  });

  it("reaches the list unsized and names the diver as a loose end", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Sizeless Sam",
          fit: { ...drysuitOnly, drysuitSize: null },
        }),
      ],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "drysuit", null)).toMatchObject({
      count: 1,
      divers: ["Sizeless Sam"],
    });
    expect(checklist.diversWithIncompleteFit).toEqual([
      { fullName: "Sizeless Sam", personId: "b1", state: "incomplete", missing: ["drysuit"] },
    ]);
  });

  it("sorts after boots and before mask and fins, every morning", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Dry Dana",
          fit: { ...fullFit, rentsDrysuit: true, drysuitSize: "ML" },
        }),
      ],
      plannedDives: 1,
    });
    expect(checklist.lines.map((line) => line.kind)).toEqual([
      "bcd",
      "regulator",
      "wetsuit",
      "boots",
      "drysuit",
      "fins",
      "weights",
    ]);
  });

  it("carries the stated drysuit size to whoever does the hands-on fit", () => {
    const flaggedAt = new Date("2026-07-24T12:00:00Z");
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Flagged Fay",
          fit: { ...drysuitOnly, needsStaffFitAt: flaggedAt, needsStaffFitNote: "No ML" },
        }),
      ],
      plannedDives: 1,
      now: flaggedAt,
    });
    // The line carries no size — that is what the flag does — so the fitter
    // would otherwise have nothing to start from.
    expect(checklist.lines[0]).toMatchObject({ kind: "drysuit", size: null, fitAtCheckIn: true });
    expect(checklist.diversNeedingStaffFit[0]?.statedSizes).toEqual([
      { kind: "drysuit", size: "ML" },
    ]);
  });
});

/**
 * **A drysuit diver never gets a wetsuit's number.** `weightPreference` is one
 * free-text answer to a question both fit forms ask against a wetsuit
 * ("Usually 12 lb with 3 mm suit"), so on a drysuit it is short by the two to
 * four kilos the suit and its undergarment add. Short is the direction that
 * cannot hold a safety stop on a near-empty tank in a suit the diver cannot
 * fully vent, and a crew reading "Drysuit ML" five lines above "Weights 12 lb
 * with 3 mm suit" gets no signal that the number was stated for another suit.
 * These tests refuse it.
 */
describe("weighting a diver in a drysuit", () => {
  const drysuitDiver = {
    ...fullFit,
    rentsWetsuit: false,
    rentsDrysuit: true,
    divesDry: true,
    drysuitSize: "ML",
    rentsWeights: true,
    weightPreference: "12 lb with 3 mm suit",
  };

  it("never puts the stated wetsuit number on a packing line", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver })],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "weights", null)).toMatchObject({
      count: 1,
      size: null,
      drysuitWeightCheck: true,
      divers: ["Dry Dana"],
    });
    // Not anywhere else on the list either: both groupings are built from the
    // same pieces, and one of them printing it would be the whole bug.
    expect(checklist.lines.some((line) => line.size === "12 lb with 3 mm suit")).toBe(false);
    const weights = checklist.diverLines[0]?.items.find((piece) => piece.kind === "weights");
    expect(weights).toMatchObject({ size: null, drysuitWeightCheck: true });
  });

  it("keeps the number off the roll call and the offline manifest too", () => {
    // `rentalFitLine` is what the rail reads (DiverRollCall, OfflineManifestView)
    // and it is built from the same pieces, so it cannot print a number the
    // packing list refused.
    const line = rentalFitLine(drysuitDiver);
    const items = line.state === "rents" ? line.items : [];
    // And says why it is blank. A bare `size: null` on the rail reads as
    // "nobody wrote a number down", which is a different job at the ladder.
    expect(items.find((item) => item.kind === "weights")).toEqual({
      kind: "weights",
      size: null,
      drysuitWeightCheck: true,
    });
  });

  it("still packs a wetsuit diver to their stated number", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Wet Wanda",
          fit: { ...drysuitDiver, rentsDrysuit: false, divesDry: false, drysuitSize: null },
        }),
      ],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "weights", "12 lb with 3 mm suit")).toMatchObject({
      count: 1,
      drysuitWeightCheck: false,
    });
  });

  it("marks the check even when nobody stated a weighting at all", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Dry Dana",
          fit: { ...drysuitDiver, weightPreference: null },
        }),
      ],
      plannedDives: 1,
    });
    // The suit is the reason, not the missing answer: a drysuit is weighted in
    // the water whether or not the diver ever wrote a number down.
    expect(lineFor(checklist, "weights", null)).toMatchObject({ drysuitWeightCheck: true });
  });

  it("keeps the in-water check apart from a weighting nobody recorded", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver }),
        diver({
          bookingId: "b2",
          fullName: "Unasked Uma",
          fit: { ...fullFit, weightPreference: null },
        }),
      ],
      plannedDives: 1,
    });
    // Two blank sizes, two different jobs at the dock: collapsed into one row
    // of two, the packer is told neither.
    const weights = checklist.lines.filter((line) => line.kind === "weights");
    expect(weights.map((line) => [line.drysuitWeightCheck, line.count, names(line)])).toEqual([
      [true, 1, ["Dry Dana"]],
      [false, 1, ["Unasked Uma"]],
    ]);
  });
});

/**
 * **A diver in their own drysuit is still in a drysuit** (H-20260916-rental-fit-describe-shop).
 *
 * Most drysuit divers own the suit and rent the rest. The weight check used to
 * key on `rentsDrysuit` — whether the shop is handing one over — so exactly
 * that population had their wetsuit number printed on the packing list and the
 * rail as a number to pack to. It keys on `divesDry` now, the diver's own
 * answer about what they wear.
 *
 * Each case rents weights and fins, because each line is gated by its own
 * rental flag: a fixture that forgot them would pass against the bug.
 */
describe("a diver in their own drysuit", () => {
  const ownDrysuit: RentalFit = {
    ...fullFit,
    rentsWetsuit: false,
    wetsuitSize: null,
    rentsDrysuit: false,
    drysuitSize: null,
    hoodSize: null,
    gloveSize: null,
    divesDry: true,
    rentsWeights: true,
    weightPreference: "12 lb with 3 mm suit",
    rentsMask: false,
    rentsFins: true,
    finSize: "US 9",
  };

  it("settles their weighting in the water rather than packing the wetsuit number", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Own-suit Olu", fit: ownDrysuit })],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "weights", null)).toMatchObject({
      count: 1,
      drysuitWeightCheck: true,
      divers: ["Own-suit Olu"],
    });
    expect(checklist.lines.some((line) => line.size === "12 lb with 3 mm suit")).toBe(false);
    expect(checklist.lines.some((line) => line.kind === "drysuit")).toBe(false);
  });

  it("says so on the roll call and the offline manifest", () => {
    const line = rentalFitLine(ownDrysuit);
    const items = line.state === "rents" ? line.items : [];
    expect(items.find((item) => item.kind === "weights")).toEqual({
      kind: "weights",
      size: null,
      drysuitWeightCheck: true,
    });
  });

  it("checks the weighting whatever the shop's catalog says about drysuits", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Own-suit Olu", fit: ownDrysuit })],
      plannedDives: 1,
      offeredKinds: ["bcd", "regulator", "wetsuit", "fins", "weights"],
    });
    expect(lineFor(checklist, "weights", null)).toMatchObject({ drysuitWeightCheck: true });
  });

  it("sizes their fins up over the boot: their own suit has one too", () => {
    // H-20260916-rental-fit-describe-shop names `drysuitFinFit` among the signals that key on what the diver
    // wears. Every drysuit has a boot, ours vulcanised or theirs, and the fit
    // forms ask the bare shoe size (dive-domain-expert review).
    expect(ownDrysuit).toMatchObject({ divesDry: true, rentsDrysuit: false, rentsFins: true });
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Own-suit Olu", fit: ownDrysuit })],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "fins", "US 9")).toMatchObject({ drysuitFinFit: true });
  });

  it("packs a wet diver renting the same kit to their stated number", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Wet Wanda", fit: { ...ownDrysuit, divesDry: false } }),
      ],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "weights", "12 lb with 3 mm suit")).toMatchObject({
      drysuitWeightCheck: false,
    });
  });
});

describe("fins for a diver in a drysuit", () => {
  const drysuitDiver = {
    ...fullFit,
    rentsDrysuit: true,
    divesDry: true,
    drysuitSize: "ML",
    rentsWetsuit: false,
    rentsMask: false,
    rentsFins: true,
    finSize: "US 9",
  };

  it("marks the fin line rather than packing the stated shoe size", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver })],
      plannedDives: 1,
    });
    // The size stays: it is where the packer sizes up from, not what they pull.
    expect(lineFor(checklist, "fins", "US 9")).toMatchObject({
      count: 1,
      drysuitFinFit: true,
      divers: ["Dry Dana"],
    });
    // Both groupings are built from the same pieces, so neither can read the
    // shoe size as the pair to hand over while the other says otherwise.
    const fins = checklist.diverLines[0]?.items.find((piece) => piece.kind === "fins");
    expect(fins).toMatchObject({ size: "US 9", drysuitFinFit: true });
  });

  it("leaves a wetsuit diver's fins as a plain size to pull", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Wet Wanda",
          fit: {
            ...drysuitDiver,
            rentsDrysuit: false,
            divesDry: false,
            drysuitSize: null,
            hoodSize: null,
            gloveSize: null,
            rentsWetsuit: true,
          },
        }),
      ],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "fins", "US 9")).toMatchObject({
      count: 1,
      drysuitFinFit: false,
    });
  });

  it("keeps the two size-9 divers on separate lines", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Dry Dana", fit: drysuitDiver }),
        diver({
          bookingId: "b2",
          fullName: "Wet Wanda",
          fit: {
            ...drysuitDiver,
            rentsDrysuit: false,
            divesDry: false,
            drysuitSize: null,
            hoodSize: null,
            gloveSize: null,
            rentsWetsuit: true,
          },
        }),
      ],
      plannedDives: 1,
    });
    // One string, two pairs off the rack. Collapsed into a row of two, the
    // packer pulls two bare-foot pairs and one of them goes back.
    const fins = checklist.lines.filter((line) => line.kind === "fins");
    expect(fins.map((line) => [line.drysuitFinFit, line.count, names(line)])).toEqual([
      [false, 1, ["Wet Wanda"]],
      [true, 1, ["Dry Dana"]],
    ]);
  });

  it("marks the line even when nobody stated a fin size at all", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Dry Dana", fit: { ...drysuitDiver, finSize: null } }),
      ],
      plannedDives: 1,
    });
    // The suit is the reason, not the missing answer.
    expect(lineFor(checklist, "fins", null)).toMatchObject({ drysuitFinFit: true });
  });

  it("leaves a flagged diver on fit-at-check-in, which is the same job in person", () => {
    const flaggedAt = new Date("2026-09-01T08:00:00Z");
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Dry Dana",
          fit: { ...drysuitDiver, needsStaffFitAt: flaggedAt },
        }),
      ],
      plannedDives: 1,
      now: flaggedAt,
    });
    expect(lineFor(checklist, "fins", null)).toMatchObject({
      fitAtCheckIn: true,
      drysuitFinFit: false,
    });
  });

  it("says it on the roll call and the offline manifest too", () => {
    // `rentalFitLine` is what the rail reads (DiverRollCall, OfflineManifestView),
    // and the rail is the last place a bare-foot number should read like the
    // pair to hand over.
    const line = rentalFitLine(drysuitDiver);
    const items = line.state === "rents" ? line.items : [];
    expect(items.find((item) => item.kind === "fins")).toEqual({
      kind: "fins",
      size: "US 9",
      drysuitFinFit: true,
    });
    // Absent, not false, on every other piece: a reader that has never heard
    // of the flag reads the same line it always did.
    expect(items.find((item) => item.kind === "bcd")).toEqual({ kind: "bcd", size: "M" });
  });
});

/**
 * **Gloves for a diver in a drysuit** (H-20261007-hood-glove-sizes, dive-domain review). Wet gloves
 * or dry gloves on a ring system are two different things off the rack, so
 * the line asks rather than reading like any other pair to pull.
 */
describe("gloves for a diver in a drysuit", () => {
  const dryGloves = {
    ...fullFit,
    rentsDrysuit: true,
    divesDry: true,
    drysuitSize: "ML",
    rentsWetsuit: false,
    rentsGloves: true,
    gloveSize: "L, 3 mm",
  };
  const wetGloves = {
    ...dryGloves,
    rentsDrysuit: false,
    divesDry: false,
    drysuitSize: null,
    rentsWetsuit: true,
  };

  it("marks the glove line and keeps the size", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Dry Dana", fit: dryGloves })],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "gloves", "L, 3 mm")).toMatchObject({
      drysuitGloves: true,
      count: 1,
    });
  });

  it("keeps a wet diver's same-size gloves on a separate, unmarked line", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Dry Dana", fit: dryGloves }),
        diver({ bookingId: "b2", fullName: "Wet Wanda", fit: wetGloves }),
      ],
      plannedDives: 1,
    });
    const gloves = checklist.lines.filter((line) => line.kind === "gloves");
    expect(gloves.map((line) => [line.drysuitGloves, names(line)])).toEqual([
      [false, ["Wet Wanda"]],
      [true, ["Dry Dana"]],
    ]);
  });

  it("leaves a flagged diver on fit-at-check-in", () => {
    const flaggedAt = new Date("2026-09-01T08:00:00Z");
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Dry Dana",
          fit: { ...dryGloves, needsStaffFitAt: flaggedAt },
        }),
      ],
      plannedDives: 1,
      now: flaggedAt,
    });
    expect(lineFor(checklist, "gloves", null)).toMatchObject({
      fitAtCheckIn: true,
      drysuitGloves: false,
    });
  });

  it("says it on the roll call, and only on the gloves", () => {
    const line = rentalFitLine(dryGloves);
    const items = line.state === "rents" ? line.items : [];
    expect(items.find((item) => item.kind === "gloves")).toEqual({
      kind: "gloves",
      size: "L, 3 mm",
      drysuitGloves: true,
    });
    const wet = rentalFitLine(wetGloves);
    const wetItems = wet.state === "rents" ? wet.items : [];
    expect(wetItems.find((item) => item.kind === "gloves")).toEqual({
      kind: "gloves",
      size: "L, 3 mm",
    });
  });
});
