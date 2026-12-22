import { expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";

const COUNTS = [1, 2, 5, 11, 21, 100, 101, 500];

const EXPECTED = {
  "en-US": {
    told: (n: number) => `Told ${n} ${n === 1 ? "diver" : "divers"} the new time.`,
    place: (n: number) => `Told ${n} ${n === 1 ? "diver" : "divers"} the new meeting point.`,
    missed: (n: number) =>
      `${n} ${n === 1 ? "diver" : "divers"} could not be reached by email or text.`,
  },
  "es-ES": {
    told: (n: number) =>
      `Avisamos del nuevo horario a ${n} ${n === 1 ? "buceador" : "buceadores"}.`,
    place: (n: number) =>
      `Avisamos del nuevo punto de encuentro a ${n} ${n === 1 ? "buceador" : "buceadores"}.`,
    missed: (n: number) =>
      `No pudimos avisar a ${n} ${n === 1 ? "buceador" : "buceadores"} por correo ni por mensaje.`,
  },
} as const;

it.each(["en-US", "es-ES"] as const)(
  "speaks the actual count, count-free while telling (%s)",
  (locale) => {
    const t = staffTranslator(locale);
    expect(t("shared.rescheduleHold.telling")).not.toMatch(/\d/);
    for (const n of COUNTS) {
      expect(t("shared.rescheduleHold.told", { count: n })).toBe(EXPECTED[locale].told(n));
      expect(t("shared.rescheduleHold.toldPlace", { count: n })).toBe(EXPECTED[locale].place(n));
      expect(t("shared.rescheduleHold.someMissed", { count: n })).toBe(EXPECTED[locale].missed(n));
    }
  },
);
