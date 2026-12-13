import { describe, expect, it } from "vitest";
import {
  buildDivePrepChecklist,
  buildHotelPickupList,
  isPrepGrouping,
  type RentalFit,
  rentalFitLine,
} from "./dive-prep";
import { diver, fullFit, lineFor, names } from "./dive-prep.test-support";

describe("a note-only fit row", () => {
  it("packs nothing and reads as not recorded on the roster", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Priya Sharma" }),
        // Uma left a note on `/ready` and never opened the gear form.
        diver({ bookingId: "b2", fullName: "Unasked Uma", fit: { ...fullFit, fitStatedAt: null } }),
      ],
      plannedDives: 1,
    });

    // One BCD, not two: Uma contributes no pieces at all.
    expect(lineFor(checklist, "bcd", fullFit.bcdSize)).toMatchObject({ count: 1 });
    expect(checklist.diverLines.find((line) => line.fullName === "Unasked Uma")).toMatchObject({
      state: "not_recorded",
      items: [],
    });
  });
});

describe("rented add-ons on the prep list", () => {
  it("packs a dive computer and a GoPro, unsized, only when rented", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Priya Sharma",
          fit: { ...fullFit, rentsDiveComputer: true, rentsGopro: true },
        }),
        // Ana rents neither add-on.
        diver({ bookingId: "b2", fullName: "Ana Ruiz" }),
      ],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "dive_computer", null)).toMatchObject({
      count: 1,
      divers: ["Priya Sharma"],
    });
    expect(lineFor(checklist, "gopro", null)).toMatchObject({ count: 1, divers: ["Priya Sharma"] });
  });

  it("reads the add-ons in the one-line fit summary", () => {
    const line = rentalFitLine({ ...fullFit, rentsDiveComputer: true, rentsGopro: true });
    expect(line.state).toBe("rents");
    const kinds = line.state === "rents" ? line.items.map((item) => item.kind) : [];
    expect(kinds).toContain("dive_computer");
    expect(kinds).toContain("gopro");
  });

  /**
   * **A hood and gloves are two pieces, each with its own size** (H-20261007-hood-glove-sizes). A
   * warm-water diver takes gloves and no hood; a quarry
   * diver takes both, the hood in its thickness, and the packer reads the
   * shop's own words for each.
   */
  it("packs a hood and gloves as separate sized pieces, and only what was asked for", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Priya Sharma",
          fit: { ...fullFit, rentsGloves: true, gloveSize: " L " },
        }),
        diver({
          bookingId: "b2",
          fullName: "Ana Ruiz",
          fit: { ...fullFit, rentsHood: true, hoodSize: "M, 7 mm", rentsGloves: true },
        }),
      ],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "gloves", "L")).toMatchObject({
      count: 1,
      divers: ["Priya Sharma"],
    });
    expect(lineFor(checklist, "hood", "M, 7 mm")).toMatchObject({
      count: 1,
      divers: ["Ana Ruiz"],
    });
    // Gloves asked for with no size are a real gap now, and the line says so
    // by carrying no size rather than dropping the pair.
    expect(lineFor(checklist, "gloves", null)).toMatchObject({ count: 1, divers: ["Ana Ruiz"] });
    expect(checklist.lines.filter((line) => line.kind === "hood")).toHaveLength(1);
  });
});

describe("buildDivePrepChecklist tanks", () => {
  it("plans one tank per diver per planned dive", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Priya Sharma" }),
        diver({ bookingId: "b2", fullName: "Ana Ruiz" }),
      ],
      plannedDives: 3,
    });
    expect(checklist.tanks).toEqual({ total: 6, air: 6, nitrox: 0 });
  });

  it("counts nitrox tanks only for a diver with a verified card", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Priya Sharma",
          wantsNitrox: true,
          hasVerifiedNitroxCard: true,
        }),
        diver({ bookingId: "b2", fullName: "Ana Ruiz" }),
      ],
      plannedDives: 2,
    });
    expect(checklist.tanks).toEqual({ total: 4, air: 2, nitrox: 2 });
    expect(checklist.nitroxBlockers).toEqual([]);
  });

  it("downgrades an unverified nitrox request to air and names it as a blocker", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Priya Sharma",
          wantsNitrox: true,
          hasVerifiedNitroxCard: false,
        }),
      ],
      plannedDives: 2,
    });
    expect(checklist.tanks).toEqual({ total: 2, air: 2, nitrox: 0 });
    expect(checklist.nitroxBlockers).toEqual([
      { bookingId: "b1", personId: "b1", fullName: "Priya Sharma", reason: "no_verified_card" },
    ]);
  });

  it("never plans fewer than one dive, whatever the trip claims", () => {
    for (const plannedDives of [0, -4, Number.NaN]) {
      const checklist = buildDivePrepChecklist({
        divers: [diver({ bookingId: "b1", fullName: "Priya Sharma" })],
        plannedDives,
      });
      expect(checklist.diveCount).toBe(1);
      expect(checklist.tanks.total).toBe(1);
    }
  });

  it("has nothing to prepare for an empty roster", () => {
    const checklist = buildDivePrepChecklist({ divers: [], plannedDives: 2 });
    expect(checklist.tanks).toEqual({ total: 0, air: 0, nitrox: 0 });
    expect(checklist.lines).toEqual([]);
  });

  it("adds one air tank per planned dive for each diving crew member", () => {
    const checklist = buildDivePrepChecklist({
      divers: [diver({ bookingId: "b1", fullName: "Priya Sharma" })],
      plannedDives: 2,
      divingCrew: ["Marcus Webb"],
    });
    expect(checklist.crewCount).toBe(1);
    expect(checklist.tanks).toEqual({ total: 4, air: 4, nitrox: 0 });
  });

  it("counts crew tanks even with no divers booked yet", () => {
    const checklist = buildDivePrepChecklist({
      divers: [],
      plannedDives: 2,
      divingCrew: ["Marcus Webb", "Ana Ruiz"],
    });
    expect(checklist.crewCount).toBe(2);
    expect(checklist.tanks).toEqual({ total: 4, air: 4, nitrox: 0 });
  });
});

describe("buildDivePrepChecklist rental lines", () => {
  it("groups identical items and sizes, listing who each is for", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Priya Sharma" }),
        diver({ bookingId: "b2", fullName: "Ana Ruiz" }),
        diver({
          bookingId: "b3",
          fullName: "Tom Vale",
          fit: { ...fullFit, wetsuitSize: "5mm L", bcdSize: "L" },
        }),
      ],
      plannedDives: 1,
    });
    expect(lineFor(checklist, "wetsuit", "5mm M")).toMatchObject({
      count: 2,
      divers: ["Ana Ruiz", "Priya Sharma"],
    });
    expect(lineFor(checklist, "wetsuit", "5mm L")).toMatchObject({
      count: 1,
      divers: ["Tom Vale"],
    });
  });

  it("treats sizes case-insensitively when grouping", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Priya Sharma", fit: { ...fullFit, bcdSize: "m" } }),
        diver({ bookingId: "b2", fullName: "Ana Ruiz", fit: { ...fullFit, bcdSize: "M" } }),
      ],
      plannedDives: 1,
    });
    expect(checklist.lines.filter((line) => line.kind === "bcd")).toHaveLength(1);
  });

  it("omits kit the diver owns, but still lists boots with no size recorded", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Priya Sharma",
          fit: { ...fullFit, rentsRegulator: false, rentsWeights: false, bootSize: "  " },
        }),
      ],
      plannedDives: 1,
    });
    // Fins don't fit over bare feet: a blank boot size is a loose end to chase,
    // not a reason to send the diver to the dock without boots.
    expect(checklist.lines.map((line) => line.kind)).toEqual(["bcd", "wetsuit", "boots", "fins"]);
    expect(lineFor(checklist, "boots", null)).toMatchObject({ count: 1 });
  });

  it("keeps a diver with no fit on file visible instead of dropping them", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Priya Sharma", fit: null }),
        diver({ bookingId: "b2", fullName: "Ana Ruiz" }),
      ],
      plannedDives: 2,
    });
    expect(checklist.diversWithIncompleteFit).toEqual([
      { fullName: "Priya Sharma", personId: "b1", state: "not_recorded", missing: [] },
    ]);
    expect(checklist.tanks.total).toBe(4);
    expect(lineFor(checklist, "bcd", "M")?.divers).toEqual(["Ana Ruiz"]);
  });

  it("sorts by kind and pushes an unrecorded size to the end of its kind", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Priya Sharma", fit: { ...fullFit, bcdSize: null } }),
        diver({ bookingId: "b2", fullName: "Ana Ruiz", fit: { ...fullFit, bcdSize: "S" } }),
      ],
      plannedDives: 1,
    });
    const bcd = checklist.lines.filter((line) => line.kind === "bcd");
    expect(bcd.map((line) => line.size)).toEqual(["S", null]);
    expect(checklist.lines[0]?.kind).toBe("bcd");
    expect(checklist.lines.at(-1)?.kind).toBe("weights");
  });
});

describe("the same packing list grouped by diver", () => {
  it("regroups exactly the pieces the by-item rows carry, one row per diver", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Priya Sharma" }),
        diver({
          bookingId: "b2",
          fullName: "Ana Ruiz",
          fit: { ...fullFit, bcdSize: "L", wetsuitSize: "5mm L", bootSize: "11", finSize: "L" },
        }),
      ],
      plannedDives: 1,
    });
    // Two groupings, one set of pieces: the totals have to agree, or the boat
    // is being told two different things about one fit.
    const piecesByItem = checklist.lines.reduce((sum, line) => sum + line.count, 0);
    const piecesByDiver = checklist.diverLines.reduce((sum, row) => sum + row.items.length, 0);
    expect(piecesByDiver).toBe(piecesByItem);
    // Alphabetical, so it is a roster to walk rather than query order.
    expect(checklist.diverLines.map((row) => row.fullName)).toEqual(["Ana Ruiz", "Priya Sharma"]);
    expect(checklist.diverLines[0]).toMatchObject({
      bookingId: "b2",
      state: "rents",
      // The same fixed item order the by-item rows read in — and boots ride
      // along with the suit here too.
      items: [
        { kind: "bcd", size: "L", fitAtCheckIn: false },
        { kind: "regulator", size: null, fitAtCheckIn: false },
        { kind: "wetsuit", size: "5mm L", fitAtCheckIn: false },
        { kind: "boots", size: "11", fitAtCheckIn: false },
        { kind: "fins", size: "L", fitAtCheckIn: false },
        { kind: "weights", size: "6 kg", fitAtCheckIn: false },
      ],
    });
  });

  it("gives a diver with nothing to pull a row, and says which nothing it is", () => {
    const ownKit: RentalFit = {
      ...fullFit,
      rentsBcd: false,
      rentsRegulator: false,
      rentsWetsuit: false,
      rentsMask: false,
      rentsFins: false,
      rentsWeights: false,
    };
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Own Kit Omar", fit: ownKit }),
        diver({ bookingId: "b2", fullName: "Unasked Uma", fit: null }),
      ],
      plannedDives: 1,
    });
    // Neither has a by-item row to appear in, and a roster you cannot walk to
    // the end of is not a roster.
    expect(checklist.lines).toEqual([]);
    expect(checklist.diverLines.map((row) => [row.fullName, row.state, row.items.length])).toEqual([
      ["Own Kit Omar", "own_kit", 0],
      ["Unasked Uma", "not_recorded", 0],
    ]);
  });

  it("blanks a flagged diver's sizes in this grouping too, keeping their pieces", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Sam Whitfield",
          fit: { ...fullFit, bcdSize: "XL", needsStaffFitAt: new Date("2026-07-20T12:00:00Z") },
        }),
      ],
      plannedDives: 1,
      now: new Date("2026-07-21T12:00:00Z"),
    });
    const row = checklist.diverLines[0];
    // The count the packer loads from is intact...
    expect(row?.items.map((piece) => piece.kind)).toEqual([
      "bcd",
      "regulator",
      "wetsuit",
      "boots",
      "fins",
      "weights",
    ]);
    // ...and no piece the flag touches names a size the shop is short of.
    expect(row?.items.find((piece) => piece.kind === "bcd")).toMatchObject({
      size: null,
      fitAtCheckIn: true,
    });
    expect(
      row?.items.filter((piece) => piece.fitAtCheckIn).every((piece) => piece.size === null),
    ).toBe(true);
    // Weights are never blanked: lead is bulk stock, and usual weighting is the
    // most safety-relevant number in the fit.
    expect(row?.items.find((piece) => piece.kind === "weights")).toMatchObject({
      size: "6 kg",
      fitAtCheckIn: false,
    });
  });

  /**
   * **One order, down the rack and down the roster** (found by a `dive-domain-expert` review).
   *
   * `rentedItems` pushes its pieces grouped by the flag that produces them,
   * and that grouping is not the packing order: the drysuit's push sits after
   * the GoPro's, while the by-item table sorts a drysuit fifth. So the two
   * groupings disagreed about the same departure — and `rentalFitLine` carries
   * this order to the roll call, the offline manifest and the diver record, so
   * a drysuit diver's rail line read "Fins over the drysuit boot ·
   * Weights: weight check in the water · Drysuit ML": both derived
   * instructions ahead of the fact they derive from, at the rail, in the dark.
   *
   * A drysuit renter with every add-on on is the one fit that catches it,
   * which is why no existing case did.
   */
  it("hands back one diver's pieces in the order the rack reads, whatever order the flags are in", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Tom Okafor",
          fit: {
            ...fullFit,
            rentsWetsuit: false,
            wetsuitSize: null,
            rentsDrysuit: true,
            drysuitSize: "ML",
            rentsDiveComputer: true,
            rentsGopro: true,
            rentsHood: true,
            rentsGloves: true,
            rentsTorch: true,
            rentsSmb: true,
          },
        }),
      ],
      plannedDives: 1,
      now: new Date("2026-07-21T12:00:00Z"),
    });

    expect(checklist.diverLines[0]?.items.map((piece) => piece.kind)).toEqual([
      "bcd",
      "regulator",
      "drysuit",
      "fins",
      "weights",
      "dive_computer",
      "hood",
      "gloves",
      "torch",
      "smb",
      // Last on purpose: the only piece here whose absence changes nothing in
      // the water, and the bottom of the list is what gets skipped at 6:40.
      "gopro",
    ]);
    // The same order the by-item grouping reads, which is the invariant that
    // was quietly false.
    expect(checklist.lines.map((line) => line.kind)).toEqual(
      checklist.diverLines[0]?.items.map((piece) => piece.kind),
    );
  });
});

describe("the packing-list grouping in the URL", () => {
  it("takes only the two groupings the page renders", () => {
    expect(isPrepGrouping("item")).toBe(true);
    expect(isPrepGrouping("diver")).toBe(true);
    // Anything else is a stale or hand-typed query string; the call site reads
    // it as the by-item default rather than rendering nothing.
    expect(isPrepGrouping("divers")).toBe(false);
    expect(isPrepGrouping("Item")).toBe(false);
    expect(isPrepGrouping(undefined)).toBe(false);
  });
});

describe("buildHotelPickupList", () => {
  it("returns an empty list when no divers have lodging/hotel pickups requested", () => {
    const divers = [
      diver({ bookingId: "b1", fullName: "Alice" }),
      diver({ bookingId: "b2", fullName: "Bob", hotelPickupLocation: null }),
      diver({ bookingId: "b3", fullName: "Charlie", hotelPickupLocation: "   " }),
    ];
    expect(buildHotelPickupList(divers)).toEqual([]);
  });

  it("extracts and sorts hotel pickups by scheduled time then hotel location", () => {
    const divers = [
      diver({
        bookingId: "b1",
        fullName: "Late Diver",
        hotelPickupLocation: "Hilton Resort",
        pickupTime: "07:45",
      }),
      diver({
        bookingId: "b2",
        fullName: "Untimed Diver",
        hotelPickupLocation: "Bay View Hotel",
        pickupTime: null,
      }),
      diver({
        bookingId: "b3",
        fullName: "Early Diver",
        hotelPickupLocation: "Sunset Palms",
        pickupTime: "07:15",
      }),
      diver({
        bookingId: "b4",
        fullName: "Mid Diver",
        hotelPickupLocation: "Aqua Lodge",
        pickupTime: "07:30",
      }),
    ];

    const result = buildHotelPickupList(divers);
    expect(result).toEqual([
      {
        bookingId: "b3",
        diverName: "Early Diver",
        hotelPickupLocation: "Sunset Palms",
        pickupTime: "07:15",
      },
      {
        bookingId: "b4",
        diverName: "Mid Diver",
        hotelPickupLocation: "Aqua Lodge",
        pickupTime: "07:30",
      },
      {
        bookingId: "b1",
        diverName: "Late Diver",
        hotelPickupLocation: "Hilton Resort",
        pickupTime: "07:45",
      },
      {
        bookingId: "b2",
        diverName: "Untimed Diver",
        hotelPickupLocation: "Bay View Hotel",
        pickupTime: null,
      },
    ]);
  });
});

describe("participant types on the packing list (ADR 20261007-participant-types)", () => {
  it("packs a rider nothing and counts no tank for them, but keeps their pickup", () => {
    const divers = [
      diver({ bookingId: "b1", fullName: "Dee Diver" }),
      diver({
        bookingId: "b2",
        fullName: "Ray Rider",
        participantType: "rider",
        hotelPickupLocation: "Reef Inn",
      }),
    ];
    const checklist = buildDivePrepChecklist({ divers, plannedDives: 2 });
    expect(checklist.diverCount).toBe(1);
    expect(checklist.tanks.total).toBe(2);
    expect(checklist.diverLines.map((line) => line.fullName)).toEqual(["Dee Diver"]);
    expect(checklist.lines.flatMap((line) => names(line))).not.toContain("Ray Rider");
    expect(buildHotelPickupList(divers).map((run) => run.diverName)).toContain("Ray Rider");
  });

  it("packs a snorkeler surface kit only, with no tank and no fit to chase", () => {
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({
          bookingId: "b1",
          fullName: "Sol Snorkel",
          participantType: "snorkeler",
          fit: { ...fullFit, bcdSize: null },
        }),
      ],
      plannedDives: 2,
    });
    expect(checklist.tanks.total).toBe(0);
    expect(checklist.diversWithIncompleteFit).toEqual([]);
    const kinds = checklist.diverLines[0]?.items.map((item) => item.kind) ?? [];
    expect(kinds).toContain("fins");
    expect(kinds).toContain("wetsuit");
    expect(kinds).not.toContain("bcd");
    expect(kinds).not.toContain("regulator");
    expect(kinds).not.toContain("weights");
  });

  it("chases a mixed boat's fits by seat: scuba for divers, surface kit for snorkelers", () => {
    // Regression: the prep list skipped every snorkeler's
    // fit while the trip pulse counted a rider with none as a gap.
    const checklist = buildDivePrepChecklist({
      divers: [
        diver({ bookingId: "b1", fullName: "Dee Diver", fit: { ...fullFit, bcdSize: null } }),
        diver({
          bookingId: "b2",
          fullName: "Sol Snorkel",
          participantType: "snorkeler",
          fit: { ...fullFit, bcdSize: null },
        }),
        diver({
          bookingId: "b3",
          fullName: "Sam Snorkel",
          participantType: "snorkeler",
          fit: { ...fullFit, wetsuitSize: null },
        }),
        diver({ bookingId: "b4", fullName: "Ray Rider", participantType: "rider", fit: null }),
      ],
      plannedDives: 2,
    });
    expect(checklist.diversWithIncompleteFit.map((row) => [row.fullName, row.missing])).toEqual([
      ["Dee Diver", ["bcd"]],
      ["Sam Snorkel", ["wetsuit"]],
    ]);
  });
});

describe("a held seat on the packing list (issue #2144)", () => {
  // A held seat may be somebody else on the matched record, so nothing of
  // that record is packed for it, even if a caller hands the record's fit
  // and card through. The seat still has its row, saying why it is empty.
  const checklist = buildDivePrepChecklist({
    divers: [
      diver({
        bookingId: "held",
        fullName: "Tom Marsh",
        identityHeld: true,
        wantsNitrox: true,
        hasVerifiedNitroxCard: true,
      }),
      diver({ bookingId: "confirmed", fullName: "Ruth Ames" }),
    ],
    plannedDives: 2,
  });

  it("packs nothing for it and gives it a row of its own kind", () => {
    expect(checklist.diverLines.find((line) => line.bookingId === "held")).toMatchObject({
      fullName: "Tom Marsh",
      state: "identity_held",
      items: [],
    });
    expect(checklist.lines.every((line) => line.count === 1)).toBe(true);
    expect(checklist.heldSeats).toEqual([
      { bookingId: "held", personId: "held", fullName: "Tom Marsh", paidFor: [] },
    ]);
  });

  it("never fills nitrox on the matched diver's card, and says why in its own words", () => {
    // Not "no verified card": the card may exist and belong to somebody else.
    // The reason sends the desk to the roster row, never the matched record
    // (dive-domain review).
    expect(checklist.tanks.nitrox).toBe(0);
    expect(checklist.nitroxBlockers).toEqual([
      {
        bookingId: "held",
        personId: "held",
        fullName: "Tom Marsh",
        reason: "identity_held",
      },
    ]);
  });

  it("does not send the desk to ask the matched record for sizes", () => {
    expect(checklist.diversWithIncompleteFit).toEqual([]);
  });
});

/**
 * **A held seat's paid gear still goes on the rack**. The seat paid for a BCD and a wetsuit at
 * checkout; its sizes
 * wait for the desk, but the pieces do not: they are counted as "fit at
 * check-in" lines, so the boat is not loaded one set short.
 */
describe("a held seat that paid for gear at checkout", () => {
  const checklist = buildDivePrepChecklist({
    divers: [
      diver({
        bookingId: "held",
        fullName: "Tom Marsh",
        identityHeld: true,
        paidRentalKinds: ["bcd", "wetsuit"],
      }),
    ],
    plannedDives: 2,
  });

  it("lists the paid pieces unsized, at check-in, with boots riding along the suit", () => {
    const line = checklist.diverLines.find((entry) => entry.bookingId === "held");
    expect(line?.state).toBe("identity_held");
    expect(line?.items.map((item) => [item.kind, item.size, item.fitAtCheckIn])).toEqual([
      ["bcd", null, true],
      ["wetsuit", null, true],
      ["boots", null, true],
    ]);
    expect(
      checklist.lines.map((entry) => [entry.kind, entry.size, entry.count, entry.fitAtCheckIn]),
    ).toEqual([
      ["bcd", null, 1, true],
      ["wetsuit", null, 1, true],
      ["boots", null, 1, true],
    ]);
  });

  it("still asks nobody for the matched record's sizes", () => {
    expect(checklist.diversWithIncompleteFit).toEqual([]);
  });

  it("says what each held seat paid for, boots not among it", () => {
    expect(checklist.heldSeats).toEqual([
      expect.objectContaining({ bookingId: "held", paidFor: ["bcd", "wetsuit"] }),
    ]);
  });
});
