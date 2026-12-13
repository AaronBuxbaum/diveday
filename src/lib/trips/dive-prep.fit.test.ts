import { describe, expect, it } from "vitest";
import { buildDivePrepChecklist, rentalFitLine, staffFitPieces } from "./dive-prep";
import { diver, fullFit, lineFor, names } from "./dive-prep.test-support";

describe("needs-staff-fit fallback (H-20260724-initial-gear-policy-sizing)", () => {
  const flaggedAt = new Date("2026-07-24T12:00:00Z");

  it("keeps a flagged diver's stated size off the lines but keeps their count", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Ada" }),
        diver({
          bookingId: "b2",
          fullName: "Ben",
          fit: { ...fullFit, needsStaffFitAt: flaggedAt, needsStaffFitNote: "No L BCD" },
        }),
      ],
      plannedDives: 2,
      now: flaggedAt,
    });
    // Ben's BCD is not laid out in his stated size — that is what the flag
    // prevents...
    expect(lineFor(checklist, "bcd", "M")?.divers).toEqual(["Ada"]);
    // ...but he still gets a BCD line, so the boat isn't loaded one short.
    const benBcd = checklist.lines.find((l) => l.kind === "bcd" && l.fitAtCheckIn);
    expect(benBcd).toMatchObject({ count: 1, size: null });
    expect(names(benBcd)).toEqual(["Ben"]);
    // The sizes he asked for ride along: the captain doing the check-in fit
    // can't edit the profile and sees no size on the line above, so without
    // this there is nothing to bring a range around.
    expect(checklist.diversNeedingStaffFit).toEqual([
      {
        personId: "b2",
        fullName: "Ben",
        note: "No L BCD",
        statedSizes: [
          { kind: "bcd", size: "M" },
          { kind: "wetsuit", size: "5mm M" },
          { kind: "boots", size: "9" },
          { kind: "fins", size: "M" },
        ],
        flaggedDaysAgo: 0,
      },
    ]);
    // ...and he is not miscounted as a diver with a gap in their fit: every
    // size he takes from the shop is on file, which is a different fact from
    // the shop being out of one of them.
    expect(checklist.diversWithIncompleteFit).toEqual([]);
  });

  it("never drops a flagged diver's unsized life support", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Ben",
          fit: { ...fullFit, rentsDiveComputer: true, needsStaffFitAt: flaggedAt },
        }),
      ],
      plannedDives: 1,
      now: flaggedAt,
    });
    // A regulator has no size to be wrong about. Leaving one off the boat to
    // avoid packing a wrong-size wetsuit is the strictly worse trade.
    expect(lineFor(checklist, "regulator", null)).toMatchObject({
      count: 1,
      divers: ["Ben"],
      fitAtCheckIn: false,
    });
    expect(lineFor(checklist, "dive_computer", null)?.count).toBe(1);
  });

  it("keeps a flagged diver's usual weighting — lead is bulk, not a size", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Ben",
          fit: { ...fullFit, weightPreference: "6 kg", needsStaffFitAt: flaggedAt },
        }),
      ],
      plannedDives: 1,
      now: flaggedAt,
    });
    // A shop is never "out of 6 kg" — lead comes in 2 lb increments — and usual
    // weighting is the most safety-relevant number in the fit: under-weighted
    // is a diver who can't hold a safety stop, over-weighted is a bad ascent.
    // Blanking it because there's no L BCD trades a real number for nothing.
    expect(lineFor(checklist, "weights", "6 kg")).toMatchObject({
      count: 1,
      divers: ["Ben"],
      fitAtCheckIn: false,
    });
  });

  it("still counts a flagged diver's tanks — gas is never sized", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Ada" }),
        diver({
          bookingId: "b2",
          fullName: "Ben",
          fit: { ...fullFit, needsStaffFitAt: flaggedAt },
        }),
      ],
      plannedDives: 3,
      now: flaggedAt,
    });
    expect(checklist.tanks.total).toBe(6);
    expect(checklist.diverCount).toBe(2);
  });

  it("reports a flagged diver with no note as a bare name", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Ada",
          fit: { ...fullFit, needsStaffFitAt: flaggedAt, needsStaffFitNote: "   " },
        }),
      ],
      plannedDives: 1,
      now: flaggedAt,
    });
    expect(checklist.diversNeedingStaffFit).toEqual([
      {
        personId: "b1",
        fullName: "Ada",
        note: null,
        statedSizes: [
          { kind: "bcd", size: "M" },
          { kind: "wetsuit", size: "5mm M" },
          { kind: "boots", size: "9" },
          { kind: "fins", size: "M" },
        ],
        flaggedDaysAgo: 0,
      },
    ]);
  });

  it("reports how stale the flag is, so an old one prompts a re-ask", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Ada",
          fit: { ...fullFit, needsStaffFitAt: flaggedAt },
        }),
      ],
      plannedDives: 1,
      now: new Date(flaggedAt.getTime() + 30 * 24 * 60 * 60 * 1000),
    });
    expect(checklist.diversNeedingStaffFit[0]?.flaggedDaysAgo).toBe(30);
  });
});

describe("rentalFitLine", () => {
  it("reads as a packing line for one diver", () => {
    // A code + params (item kinds and sizes), never a rendered sentence — the
    // caller resolves each item's word through its own bundle
    // (src/i18n/rental-labels.ts's `rentalFitLineText` for staff surfaces).
    expect(rentalFitLine(fullFit)).toEqual({
      state: "rents",
      items: [
        { kind: "bcd", size: "M" },
        { kind: "regulator", size: null },
        { kind: "wetsuit", size: "5mm M" },
        { kind: "boots", size: "9" },
        { kind: "fins", size: "M" },
        { kind: "weights", size: "6 kg" },
      ],
    });
  });

  it("names a snorkeler's surface kit only, and nothing for a rider", () => {
    // Regression: the manifests listed a
    // snorkeler's BCD and regulator, kit nobody hands someone staying on top.
    expect(rentalFitLine(fullFit, undefined, "snorkeler")).toEqual({
      state: "rents",
      items: [
        { kind: "wetsuit", size: "5mm M" },
        { kind: "boots", size: "9" },
        { kind: "fins", size: "M" },
      ],
    });
    expect(rentalFitLine(fullFit, undefined, "rider")).toEqual({ state: "own_kit" });
    expect(rentalFitLine(fullFit, undefined, "diver")).toEqual(rentalFitLine(fullFit));
  });

  it("distinguishes a diver who brings their own kit from one nobody asked", () => {
    // Collapsing these two reads as reassurance the shop has not earned.
    expect(rentalFitLine(null)).toEqual({ state: "not_recorded" });
    expect(
      rentalFitLine({
        ...fullFit,
        rentsBcd: false,
        rentsRegulator: false,
        rentsWetsuit: false,
        rentsMask: false,
        rentsFins: false,
        rentsWeights: false,
      }),
    ).toEqual({ state: "own_kit" });
  });

  it("reads a row that carries only the diver's note as nobody asked", () => {
    // `rental_fit_profiles` has a second writer — the diver's
    // free-text note, saved on its own. Every `rents_*` column defaults to
    // true, so without `fitStatedAt` a diver who typed one sentence and nothing
    // else would arrive on the packing list renting a full kit in no size.
    expect(rentalFitLine({ ...fullFit, fitStatedAt: null })).toEqual({ state: "not_recorded" });
  });

  it("keeps a hand-built fit on the list — only an explicit null means note-only", () => {
    // The offline manifest snapshot and these tests build a `RentalFit` by
    // hand; an absent `fitStatedAt` must not silently drop a real diver.
    expect(rentalFitLine(fullFit)).toMatchObject({ state: "rents" });
  });

  it("reads a flagged diver as an open job, not a size to hand over", () => {
    const flaggedAt = new Date("2026-07-24T12:00:00Z");
    expect(rentalFitLine({ ...fullFit, needsStaffFitAt: flaggedAt })).toEqual({
      state: "needs_staff_fit",
      note: null,
    });
    // The note rides along so the dock knows what's short without a click.
    expect(
      rentalFitLine({ ...fullFit, needsStaffFitAt: flaggedAt, needsStaffFitNote: "No L BCD" }),
    ).toEqual({ state: "needs_staff_fit", note: "No L BCD" });
  });
});

/** The pieces the Gear tab still offers a picker for, sizes blanked. */
describe("staffFitPieces", () => {
  const flaggedAt = new Date("2026-07-24T12:00:00Z");

  it("names every piece a flagged diver rents, with no size to pull", () => {
    expect(staffFitPieces({ ...fullFit, needsStaffFitAt: flaggedAt })).toEqual([
      { kind: "bcd", size: null },
      { kind: "regulator", size: null },
      { kind: "wetsuit", size: null },
      { kind: "boots", size: null },
      { kind: "fins", size: null },
      // Lead keeps its number: the flag never blanks it (`rentedItems`).
      { kind: "weights", size: "6 kg" },
    ]);
  });

  it("is empty for a fit with no flag, or no fit at all", () => {
    expect(staffFitPieces(fullFit)).toEqual([]);
    expect(staffFitPieces(null)).toEqual([]);
  });
});

/**
 * **A fit is counted per item, not per row** (glossary — *Complete rental fit*).
 *
 * The prep list used to ask only whether a fit row existed, which excused the
 * commoner gap: a diver who ticked BCD, wetsuit and weights and supplied one
 * shoe size had a row, so the packing list called them done and the packer
 * found out at the rack. These pin the widened meaning, in both directions.
 */
describe("divers with an incomplete fit", () => {
  it("names a diver who rents a piece with no size, even though a fit row exists", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        // Rents everything, and the only size anybody typed is a fin size.
        diver({
          bookingId: "b1",
          fullName: "Partial Pat",
          fit: { ...fullFit, bcdSize: null, wetsuitSize: null, weightPreference: null },
        }),
      ],
      plannedDives: 2,
    });
    expect(checklist.diversWithIncompleteFit).toEqual([
      {
        fullName: "Partial Pat",
        personId: "b1",
        state: "incomplete",
        missing: ["bcd", "wetsuit", "weights"],
      },
    ]);
  });

  it("still packs every piece a partially-fitted diver rents", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Partial Pat", fit: { ...fullFit, bcdSize: null } }),
      ],
      plannedDives: 1,
    });
    // The sizes they did give are real, and dropping their pieces to punish
    // the gap would send the boat out a BCD short.
    expect(checklist.lines.map((line) => line.kind)).toEqual([
      "bcd",
      "regulator",
      "wetsuit",
      "boots",
      "fins",
      "weights",
    ]);
    expect(lineFor(checklist, "bcd", null)).toMatchObject({ count: 1, divers: ["Partial Pat"] });
    expect(checklist.tanks.total).toBe(1);
  });

  it("leaves a fully-sized diver out of it", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Complete Cleo" })],
      plannedDives: 1,
    });
    expect(checklist.diversWithIncompleteFit).toEqual([]);
  });

  it("keeps 'nobody asked' apart from 'asked and half blank' — the fixes differ", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Unasked Uma", fit: null }),
        diver({ bookingId: "b2", fullName: "Partial Pat", fit: { ...fullFit, bcdSize: null } }),
      ],
      plannedDives: 1,
    });
    expect(checklist.diversWithIncompleteFit.map((row) => [row.fullName, row.state])).toEqual([
      ["Unasked Uma", "not_recorded"],
      ["Partial Pat", "incomplete"],
    ]);
    // "Nothing on file" names no pieces: the answer is "all of it", and listing
    // five items would say less than the state already does.
    expect(checklist.diversWithIncompleteFit[0]?.missing).toEqual([]);
  });

  it("never asks for a size the one-size gear doesn't have", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Reg Only Rae",
          fit: {
            ...fullFit,
            rentsBcd: false,
            rentsWetsuit: false,
            rentsMask: false,
            rentsFins: false,
            rentsWeights: false,
            rentsDiveComputer: true,
            rentsGopro: true,
            rentsDrysuit: false,
            rentsHood: false,
            rentsGloves: false,
            rentsTorch: false,
            rentsSmb: false,
            bcdSize: null,
            wetsuitSize: null,
            bootSize: null,
            finSize: null,
            weightPreference: null,
          },
        }),
      ],
      plannedDives: 1,
    });
    expect(checklist.diversWithIncompleteFit).toEqual([]);
  });

  it("stops asking once the shop drops that item from its catalog", () => {
    const divers = [
      diver({ bookingId: "b1", fullName: "Partial Pat", fit: { ...fullFit, bcdSize: null } }),
    ];
    expect(
      buildDivePrepChecklist({ divers, plannedDives: 1, offeredKinds: ["bcd", "wetsuit"] })
        .diversWithIncompleteFit,
    ).toMatchObject([{ state: "incomplete", missing: ["bcd"] }]);
    // Same fit, a shop that no longer rents BCDs: no size to hand over, so no
    // size to chase.
    expect(
      buildDivePrepChecklist({ divers, plannedDives: 1, offeredKinds: ["wetsuit", "fins"] })
        .diversWithIncompleteFit,
    ).toEqual([]);
  });
});
