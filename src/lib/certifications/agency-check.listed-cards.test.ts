import { describe, expect, it } from "vitest";
import {
  AGENCY_CHECKS,
  type AgencyListedKind,
  agencyListedCards,
  foldText,
  isJudgedAgency,
  LISTED_CARD_WORDING,
} from "./agency-check";
import { lena } from "./agency-check.test-support";

/**
 * **The other cards the agency's page lists** (layer 3). After a match the
 * same page may show the diver's nitrox and specialty cards; these are offered
 * to the staffer as pending cards. The adversarial cases are the point: a
 * neighbour's cards, a card the diver already holds, wording nobody put in the
 * table, and a page that never matched.
 */
describe("agencyListedCards", () => {
  const listed = (
    pageText: string,
    overrides: Partial<Parameters<typeof agencyListedCards>[0]> = {},
  ) =>
    agencyListedCards({
      agency: "naui",
      level: "open_water",
      ...lena,
      birthDate: "1990-04-12",
      today: "2026-10-14",
      pageText,
      held: new Set<AgencyListedKind>(),
      ...overrides,
    });
  const kinds = (cards: ReturnType<typeof agencyListedCards>) => cards.map((card) => card.kind);
  const NAUI = [
    "Verify Certification",
    "Lena Ortiz 04/12/1990",
    "Card N-12345",
    "Open Water Diver",
    "Enriched Air Nitrox Diver 32 · 05/12/2021",
    "Deep Diver",
  ].join("\n");
  const NAUI_EVIDENCE =
    "Lena Ortiz 04/12/1990 · Card N-12345 · Open Water Diver · Enriched Air Nitrox Diver 32 · 05/12/2021 · Deep Diver";

  it("offers the nitrox and specialty cards listed in the diver's own record, in the agency's words", () => {
    expect(listed(NAUI)).toEqual([
      {
        kind: "nitrox",
        words: "Enriched Air Nitrox Diver",
        evidence: NAUI_EVIDENCE,
        cardNumber: null,
      },
      { kind: "deep", words: "Deep Diver", evidence: NAUI_EVIDENCE, cardNumber: null },
    ]);
  });

  it("keeps the name line to the diver's name in a listed card's words", () => {
    const page = NAUI.replace("Lena Ortiz", "Lena Ortiz (referred by Mark Lee)");
    const cards = listed(page);
    expect(kinds(cards)).toEqual(["nitrox", "deep"]);
    expect(cards[0]?.evidence).toBe(NAUI_EVIDENCE);
  });

  /** Each agency's wording, held to the words its page prints (D4 of the layer 3 review). */
  it.each([
    ["naui", "Wreck Diver (External Survey)", "wreck"],
    ["naui", "Wreck Diver", "wreck"],
  ] as const)("reads %s's %s as %s", (agency, line, kind) => {
    const record = ["Lena Ortiz 04/12/1990", "Card N-12345", "Open Water Diver", line].join("\n");
    expect(kinds(listed(record, { agency, birthDate: "1990-04-12" }))).toEqual([kind]);
  });

  it.each([
    ["naui", "Enriched Air Nitrox Instructor"],
    ["naui", "Wreck Penetration Diver"],
  ] as const)("does not read %s's %s", (agency, line) => {
    const record = ["Lena Ortiz 04/12/1990", "Card N-12345", "Open Water Diver", line].join("\n");
    expect(listed(record, { agency, birthDate: "1990-04-12" })).toEqual([]);
  });

  it("reads GUE's nitrox from Recreational Diver 1, which bundles it, on the diver's own number", () => {
    const gue = ["Lena Ortiz", "GUE-4411", "Recreational Diver 1"].join("\n");
    expect(
      listed(gue, { agency: "gue", cardNumber: "GUE-4411" }).map((card) => [
        card.kind,
        card.words,
        card.cardNumber,
      ]),
    ).toEqual([["nitrox", "Recreational Diver 1", null]]);
    expect(
      listed(gue, {
        agency: "gue",
        cardNumber: "GUE-4411",
        held: new Set<AgencyListedKind>(["nitrox"]),
      }),
    ).toEqual([]);
  });

  /**
   * SDI and CMAS number each card (D2), so a listed card takes the number on
   * its own line, never the checked card's; with none, or with two, it has
   * none and is confirmed through the sighting.
   */
  describe("where the agency numbers each card", () => {
    const sdi = (...lines: string[]) =>
      listed(["Lena Ortiz 04/12/1990", "Open Water Scuba Diver #SDI-1001", ...lines].join("\n"), {
        agency: "sdi",
        birthDate: "1990-04-12",
        cardNumber: "SDI-1001",
      }).map((card) => [card.kind, card.cardNumber]);

    it("takes the number printed on the card's own line", () => {
      expect(sdi("Computer Nitrox Diver 03/02/2019 #SDI-2002", "Deep Diver 778899")).toEqual([
        ["nitrox", "SDI-2002"],
        ["deep", "778899"],
      ]);
    });

    it("takes none when the line shows none, two, or only the checked card's", () => {
      expect(sdi("Computer Nitrox Diver 03/02/2019")).toEqual([["nitrox", null]]);
      expect(sdi("Computer Nitrox Diver 778899 / 991122")).toEqual([["nitrox", null]]);
      expect(sdi("Computer Nitrox Diver SDI-1001")).toEqual([["nitrox", null]]);
      // Two cards on one line: whose number it is, nobody can say.
      expect(sdi("Deep Diver · Wreck Diver 778899").sort()).toEqual([
        ["deep", null],
        ["wreck", null],
      ]);
    });

    it("never takes a number where the agency numbers the diver", () => {
      const record = [
        "Lena Ortiz 04/12/1990",
        "Card N-12345",
        "Open Water Diver",
        "Deep Diver 778899",
      ];
      expect(listed(record.join("\n")).map((card) => card.cardNumber)).toEqual([null]);
    });
  });

  /**
   * A recreational card DiveDay holds no kind for neither offers nor ends the
   * record (D3), so the cards under it are still read. Anything else still ends it.
   */
  it.each([
    ["naui", "Underwater Navigation"],
    ["naui", "Boat Diver 04/03/2020"],
    ["naui", "Skin Diver"],
  ] as const)("passes over %s's %s and reads on", (agency, line) => {
    const deep = "Deep Diver";
    const record = ["Lena Ortiz 04/12/1990", "Card N-12345", "Open Water Diver", line, deep];
    expect(kinds(listed(record.join("\n"), { agency, birthDate: "1990-04-12" }))).toEqual(["deep"]);
  });

  it("still ends the record at a technical or professional rating after a pass-over", () => {
    const record = [
      "Lena Ortiz 04/12/1990",
      "Card N-12345",
      "Open Water Diver",
      "Underwater Navigation",
      "Tec Navigation",
      "Deep Diver",
    ];
    expect(listed(record.join("\n"))).toEqual([]);
  });

  it("offers nothing without a match", () => {
    expect(listed(NAUI.replace("Open Water Diver", "Scuba Skills Update"))).toEqual([]);
    expect(listed(NAUI, { cardNumber: "N-99999" })).toEqual([]);
    expect(listed("No results found")).toEqual([]);
  });

  it("never offers a neighbour's cards", () => {
    // A neighbour's bare name ends the record: nothing after it is read.
    const neighbour = [
      "Lena Ortiz 04/12/1990",
      "Card N-12345",
      "Open Water Diver",
      "Mark Lee",
      "Enriched Air Nitrox Diver",
    ].join("\n");
    expect(listed(neighbour)).toEqual([]);
    // Nor a neighbour's name and card on one line, or anything under it.
    const oneLine = [
      "Lena Ortiz 04/12/1990",
      "Card N-12345",
      "Open Water Diver",
      "Mark Lee Deep Diver",
      "Wreck Diver",
    ].join("\n");
    expect(listed(oneLine)).toEqual([]);
    expect(JSON.stringify(listed(oneLine))).not.toContain("Mark Lee");
    // Nor a neighbour's birth date and the cards under it.
    const naui = [
      "Lena Ortiz 04/12/1990",
      "Advanced Scuba Diver",
      "03/09/1987",
      "Night Diver",
    ].join("\n");
    expect(listed(naui, { agency: "naui", birthDate: "1990-04-12" })).toEqual([]);
  });

  it("reads only the records that carry this diver's birth date, never a namesake's", () => {
    const page = [
      "Lena Ortiz 04/12/1990",
      "09/03/1987",
      "Deep Diver",
      "Lena Ortiz 04/12/1990",
      "04/12/1990",
      "Scuba Diver",
      "Night Diver",
    ].join("\n");
    expect(kinds(listed(page, { agency: "naui", birthDate: "1990-04-12" }))).toEqual(["night"]);
  });

  it("never offers a card the diver already holds", () => {
    expect(kinds(listed(NAUI, { held: new Set<AgencyListedKind>(["nitrox"]) }))).toEqual(["deep"]);
    expect(listed(NAUI, { held: new Set<AgencyListedKind>(["nitrox", "deep"]) })).toEqual([]);
  });

  it("ignores wording that is not in the agency's table, rather than guessing", () => {
    const unknown = (line: string) =>
      listed(["Lena Ortiz", "Card N-12345", "Open Water Diver", line].join("\n"));
    // Another agency's words, a technical or professional rating, a card DiveDay has no kind for.
    for (const line of [
      "Enriched Air Diver",
      "Advanced Nitrox",
      "Enriched Air Nitrox Instructor",
      "Deep Diver Instructor",
      "Tec Deep Diver",
      "Sidemount Diver",
      "Nitrox",
    ]) {
      expect(unknown(line), line).toEqual([]);
    }
  });

  it("reads no further than the first line it cannot explain", () => {
    const page = [
      "Lena Ortiz 04/12/1990",
      "Card N-12345",
      "Open Water Diver",
      "Freediver Level 2",
      "Deep Diver",
    ].join("\n");
    expect(listed(page)).toEqual([]);
  });

  it("offers nothing from a limited or unfinished record", () => {
    // DiveChek's row for one card says it is revoked: that row offers nothing.
    const rows = [
      "Lena Ortiz 12 Apr 1990 Open Water Diver 15 Jun 2015",
      "Lena Ortiz 12 Apr 1990 Enriched Air Diver Revoked",
    ].join("\n");
    expect(listed(rows, { agency: "padi", cardNumber: null, birthDate: "1990-04-12" })).toEqual([]);
    expect(listed(NAUI.replace("Deep Diver", "Deep Diver (in progress)"))).toEqual([]);
  });

  describe("on PADI DiveChek", () => {
    const padi = (
      pageText: string,
      overrides: Partial<Parameters<typeof agencyListedCards>[0]> = {},
    ) =>
      listed(pageText, { agency: "padi", cardNumber: null, birthDate: "1990-04-12", ...overrides });

    it("reads one row per certification, and the instructor named after a card's date", () => {
      const rows = [
        "1 diver found",
        "Lena Ortiz 12 Apr 1990 Open Water Diver 15 Jun 2015 Instructor #123456 Dive Center XYZ",
        "Lena Ortiz 12 Apr 1990 Enriched Air Diver 2 Feb 2020 Instructor #123456 Dive Center XYZ",
        "Lena Ortiz 12 Apr 1990 Dry Suit Diver 3 Mar 2021",
      ].join("\n");
      expect(padi(rows).map((card) => [card.kind, card.words])).toEqual([
        ["nitrox", "Enriched Air Diver"],
        ["drysuit", "Dry Suit Diver"],
      ]);
    });

    it("reads a card listed under the diver's name and birth date", () => {
      const grouped = [
        "Lena Ortiz",
        "Date of Birth: 12 Apr 1990",
        "Open Water Diver 15 Jun 2015",
        "Enriched Air Diver 2 Feb 2020",
        "Cavern Diver",
      ].join("\n");
      expect(kinds(padi(grouped))).toEqual(["nitrox", "cavern"]);
    });

    it("never reads a professional rating as the diver's card", () => {
      const pro = [
        "Lena Ortiz",
        "Date of Birth: 12 Apr 1990",
        "Open Water Diver 15 Jun 2015",
        "Deep Diver Instructor",
        "Wreck Diver",
      ].join("\n");
      expect(padi(pro)).toEqual([]);
    });

    it("reads PADI's 'Specialty' after a specialty's name, never before a trainer's word", () => {
      const grouped = (line: string) =>
        padi(
          [
            "Lena Ortiz",
            "Date of Birth: 12 Apr 1990",
            "Open Water Diver 15 Jun 2015",
            line,
            "Wreck Diver",
          ].join("\n"),
        );
      expect(kinds(grouped("Deep Diver Specialty 2 Feb 2020"))).toEqual(["deep", "wreck"]);
      expect(grouped("Deep Diver Specialty Instructor")).toEqual([]);
    });

    it("passes over a dated recreational card it holds no kind for, and reads on", () => {
      const grouped = [
        "Lena Ortiz",
        "Date of Birth: 12 Apr 1990",
        "Open Water Diver 15 Jun 2015",
        "Peak Performance Buoyancy 2 Feb 2020",
        "Enriched Air Diver 4 Apr 2021",
      ].join("\n");
      expect(kinds(padi(grouped))).toEqual(["nitrox"]);
    });

    it("offers nothing when DiveChek lists several divers", () => {
      const page = [
        "Lena Ortiz",
        "Date of Birth: 12 Apr 1990",
        "Open Water Diver",
        "Lena Ortiz",
        "Date of Birth: 3 Sep 1987",
        "Enriched Air Diver",
      ].join("\n");
      expect(padi(page)).toEqual([]);
    });
  });

  it("holds a closed table for every agency the extension checks, never a level's own words", () => {
    expect(Object.keys(LISTED_CARD_WORDING).sort()).toEqual(
      Object.keys(AGENCY_CHECKS).filter(isJudgedAgency).sort(),
    );
    for (const words of Object.values(LISTED_CARD_WORDING)) {
      for (const phrase of Object.values(words).flat()) {
        expect(foldText(phrase)).not.toMatch(/instructor|junior|tec /);
      }
    }
  });
});
