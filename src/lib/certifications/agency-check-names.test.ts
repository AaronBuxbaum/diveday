import { describe, expect, it } from "vitest";
import {
  agencyCheckLookup,
  alternateNameSplit,
  judgeAgencyPage,
  nameOverride,
} from "./agency-check";

const base = {
  agency: "naui",
  fullName: "Lena María Ortiz",
  dateOfBirth: "1990-04-12",
  identifier: "N-12345",
} as const;

/** What a lookup types, and what a record lacks for one (evaluation 2026-12, layer 6). */
describe("agencyCheckLookup and the diver's name", () => {
  /** extension-certs-11: a card with no button says what the record lacks. */
  it("says what the record lacks when there is no lookup to type", () => {
    expect(agencyCheckLookup({ ...base, dateOfBirth: null })).toEqual({
      query: null,
      missing: "birth_date",
    });
    expect(agencyCheckLookup({ ...base, agency: "gue", identifier: null })).toEqual({
      query: null,
      missing: "card_number",
    });
    expect(
      agencyCheckLookup({ ...base, agency: "cmas", identifier: null, dateOfBirth: null }),
    ).toEqual({
      query: null,
      missing: "birth_date",
    });
    // An agency with no check, or a name with no last word, lacks nothing the staffer can add.
    expect(agencyCheckLookup({ ...base, agency: "other" })).toEqual({ query: null, missing: null });
    expect(agencyCheckLookup({ ...base, fullName: "Lena" })).toEqual({
      query: null,
      missing: null,
    });
  });
  /** extension-certs-10: a third word is read the other way once, as part of the family name. */
  it("reads a name of three or more words with the rest as the family name, as a second try", () => {
    expect(alternateNameSplit("María García López")).toEqual({
      firstName: "María",
      lastName: "García López",
    });
    expect(alternateNameSplit("Ana de la Cruz")).toEqual({
      firstName: "Ana",
      lastName: "de la Cruz",
    });
    expect(alternateNameSplit("Lena Ortiz")).toBeNull();
  });
  it("takes a typed name only with both boxes filled, and no longer than a lookup box", () => {
    expect(nameOverride(" Robert ", "Smith  Jones")).toEqual({
      firstName: "Robert",
      lastName: "Smith Jones",
    });
    expect(nameOverride("Robert", " ")).toBeNull();
    expect(nameOverride(null, "Smith")).toBeNull();
    expect(nameOverride("R".repeat(101), "Smith")).toBeNull();
  });
});

describe("an SSI card", () => {
  it("is filled for the staffer on SSI's own page: the name and birth date, never the number", () => {
    expect(agencyCheckLookup({ ...base, agency: "ssi" }).query).toEqual({
      agency: "ssi",
      firstName: "Lena",
      lastName: "Ortiz",
      birthDate: "1990-04-12",
      cardNumber: null,
    });
  });
});

describe("a TDI card", () => {
  it("is searched on SDI's page, by name and birth date", () => {
    expect(agencyCheckLookup({ ...base, agency: "tdi" }).query).toEqual({
      agency: "tdi",
      firstName: "Lena",
      lastName: "Ortiz",
      birthDate: "1990-04-12",
      cardNumber: null,
    });
  });

  /** extension-certs-09: a TDI card is judged by SDI's page and wording. */
  it("reads a TDI card on SDI's page", () => {
    expect(
      judgeAgencyPage({
        agency: "tdi",
        level: "advanced_open_water",
        firstName: "Lena",
        lastName: "Ortiz",
        birthDate: "1990-04-12",
        cardNumber: null,
        today: "2026-10-14",
        pageText: "Lena Ortiz\n1990-04-12\nAdvanced Adventure Diver",
      }).verdict,
    ).toBe("match");
  });
});
