import { describe, expect, it } from "vitest";
import { DIVER_LOCALES } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";

const COUNTED = [
  "settings.import.issues.specialtyImportedVerified",
  "settings.import.issues.specialtyImportedPending",
  "settings.import.wizard.waiverRowsNotice",
  "settings.import.wizard.visitRowsNotice",
  "settings.import.wizard.paymentHistoryRowsNotice",
  "settings.import.wizard.submit",
  "settings.import.wizard.result.waiversLine",
  "settings.import.wizard.result.visitsLine",
  "settings.import.wizard.result.paymentHistoryLine",
  "settings.import.wizard.result.notesLine",
  "settings.import.wizard.result.cardsCertifications",
  "settings.import.wizard.result.cardsSpecialty",
  "settings.import.wizard.result.cardsNitrox",
] as const;

describe("the import wizard's counted copy", () => {
  for (const locale of DIVER_LOCALES) {
    const t = staffTranslator(locale);

    for (const count of [1, 3]) {
      it(`resolves every counted sentence in ${locale} at ${count}`, () => {
        for (const key of COUNTED) {
          const rendered = t(key, { count });
          expect(rendered, `${locale} ${key} at ${count}`).not.toContain("{");
          expect(rendered, `${locale} ${key} at ${count}`).not.toBe(key);
        }
      });
    }

    for (const count of [1, 3]) {
      it(`keeps the card counts in the result sentence in ${locale} at ${count}`, () => {
        const cards = "2 certifications and 1 nitrox card";
        expect(t("settings.import.wizard.result.cardsLine", { count, cards })).toContain(cards);
      });
    }

    for (const count of [0, 1, 2, 1000]) {
      it(`says how many bookings are after today, and where they were sold, in ${locale} at ${count}`, () => {
        const booking = t("settings.import.wizard.bookingsAfterToday", {
          count,
          system: "FareHarbor",
        });
        expect(booking).not.toContain("{");
        expect(booking).toContain(String(count));

        expect(t("settings.import.wizard.bookingsAfterTodayMore", { count })).toBe(
          `${locale === "en-US" ? "And" : "Y"} ${count} ${locale === "en-US" ? "more." : "más."}`,
        );
      });
    }
  }

  const en = staffTranslator("en-US");

  it("reads the bookings-after-today sentence the way the sheet asked for it", () => {
    expect(
      en("settings.import.wizard.bookingsAfterToday", { count: 14, system: "FareHarbor" }),
    ).toBe(
      "14 bookings are after today. They aren’t seats here. Add them on the board, or keep them in FareHarbor until they sail.",
    );
  });

  it("mixes counts in the cards line rather than forcing them to agree", () => {
    expect([
      en("settings.import.wizard.result.cardsCertifications", { count: 1 }),
      en("settings.import.wizard.result.cardsSpecialty", { count: 2 }),
      en("settings.import.wizard.result.cardsNitrox", { count: 0 }),
    ]).toEqual(["1 certification", "2 specialty certifications", "0 nitrox certifications"]);
  });
});
