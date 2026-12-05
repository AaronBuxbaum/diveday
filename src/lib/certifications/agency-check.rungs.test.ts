import { describe, expect, it } from "vitest";
import { judgeAgencyPage } from "./agency-check";

const lena = {
  firstName: "Lena",
  lastName: "Ortiz",
  birthDate: "1990-04-12",
  cardNumber: "N-12345",
} as const;

function judge(pageText: string, overrides: Partial<Parameters<typeof judgeAgencyPage>[0]> = {}) {
  return judgeAgencyPage({
    agency: "naui",
    level: "open_water",
    ...lena,
    today: "2026-10-14",
    pageText,
    ...overrides,
  });
}

/** A higher rung is only issued over the lower one, so it certifies the lower claim. */
describe("judgeAgencyPage and a higher rung", () => {
  it("takes a higher rung on the diver's own record for a lower claim", () => {
    expect(judge("Lena Ortiz\n1990-04-12\nRescue Diver").verdict).toBe("match");
    expect(judge("Lena Ortiz\n1990-04-12\nRescue Scuba Diver").verdict).toBe("match");
    expect(
      judge("Lena Ortiz\n1990-04-12\nRescue Diver", { level: "advanced_open_water" }).verdict,
    ).toBe("match");
    const cmas = { agency: "cmas", cardNumber: "CMAS-77" } as const;
    expect(judge("Lena Ortiz\nCMAS-77\n2-Star Diver", cmas).verdict).toBe("match");
  });

  it("never takes a higher rung that is not the diver's, limited, or another diver's", () => {
    // Another diver's row, under this diver's.
    expect(
      judge(["Lena Ortiz", "1990-04-12", "Skin Diver", "Sam Ortiz", "Rescue Diver"].join("\n"))
        .verdict,
    ).toBe("level_unconfirmed");
    // A trainer's title on the record line.
    expect(judge("Lena Ortiz\n1990-04-12\nRescue Diver Instructor").verdict).toBe("limited_card");
    // A junior or unfinished higher rung.
    expect(judge("Lena Ortiz\n1990-04-12\nJunior Rescue Diver").verdict).toBe("limited_card");
    // Someone by this name with another birth date.
    expect(judge("Lena Ortiz\n1985-07-01\nRescue Diver").verdict).toBe("namesake");
  });

  it("certifies a PADI Open Water card from a DiveChek record that shows only a higher rung", () => {
    const divechek = [
      "DiveChek",
      "1 diver found",
      "Lena Ortiz",
      "Date of Birth: 12 Apr 1990",
      "Rescue Diver 15 Jun 2015 1506AB1234",
    ].join("\n");
    expect(judge(divechek, { agency: "padi", cardNumber: null }).verdict).toBe("match");
    // The card number on the record must still be the card's.
    expect(judge(divechek, { agency: "padi", cardNumber: "9999ZZ0000" }).verdict).toBe(
      "level_unconfirmed",
    );
  });
});
