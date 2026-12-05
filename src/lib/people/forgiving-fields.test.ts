import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  displayStoredPhone,
  displayStoredPhoneWhole,
  formatWallTime,
  isNeverForgivingFieldName,
  readTypedDate,
  readTypedMoney,
  readTypedName,
  readTypedPhone,
  readTypedTime,
} from "./forgiving-fields";

/**
 * ADR 20260906-before-you-ask, decision 3: every specimen on the canvas's
 * Fields board, as a table, in both locales. A reader that cannot read the text
 * answers `null`, so the field leaves what was typed alone.
 */
describe("readTypedTime", () => {
  it.each([
    ["7", "07:00", "7:00 AM"],
    ["7:30", "07:30", "7:30 AM"],
    ["7.30", "07:30", "7:30 AM"],
    ["730", "07:30", "7:30 AM"],
    ["1p", "13:00", "1:00 PM"],
    ["1 pm", "13:00", "1:00 PM"],
    ["1:00 pm", "13:00", "1:00 PM"],
    ["13", "13:00", "1:00 PM"],
    ["12", "12:00", "12:00 PM"],
    ["12a", "00:00", "12:00 AM"],
    ["12:30 pm", "12:30", "12:30 PM"],
    ["07:00", "07:00", "7:00 AM"],
  ])("reads %j as %s (%s)", (raw, canonical, label) => {
    expect(readTypedTime(raw, "en-US")).toEqual({ canonical, label });
  });

  it("labels in the reader's language", () => {
    expect(readTypedTime("7", "es-ES")?.canonical).toBe("07:00");
    expect(readTypedTime("13", "es-ES")?.label).toBe(formatWallTime("13:00", "es-ES"));
  });

  it.each(["", "abc", "25", "7:75", "13 pm", "0 am"])("leaves %j alone", (raw) => {
    expect(readTypedTime(raw)).toBeNull();
  });
});

describe("readTypedDate", () => {
  // Thursday, August 27, 2026 — the week every canvas since Clearwater holds to.
  const today = "2026-08-27";

  it("reads a weekday as the next one, never today", () => {
    expect(readTypedDate("sat", today, "en-US")).toEqual({
      canonical: "2026-08-29",
      label: "Sat, Aug 29",
    });
    expect(readTypedDate("Saturday", today, "en-US")?.canonical).toBe("2026-08-29");
    expect(readTypedDate("thu", today, "en-US")?.canonical).toBe("2026-09-03");
    expect(readTypedDate("mon", today, "en-US")?.canonical).toBe("2026-08-31");
  });

  it("reads the weekday in Spanish for a shop in Cozumel", () => {
    expect(readTypedDate("sáb", today, "es-ES")?.canonical).toBe("2026-08-29");
    expect(readTypedDate("sábado", today, "es-ES")?.canonical).toBe("2026-08-29");
    expect(readTypedDate("jue", today, "es-ES")?.canonical).toBe("2026-09-03");
  });

  it("reads month and day in the locale's own order, rolling to next year when past", () => {
    expect(readTypedDate("9/12", today, "en-US")?.canonical).toBe("2026-09-12");
    expect(readTypedDate("9/12", today, "es-ES")?.canonical).toBe("2026-12-09");
    expect(readTypedDate("3/1", today, "en-US")?.canonical).toBe("2027-03-01");
    expect(readTypedDate("3/1/27", today, "en-US")?.canonical).toBe("2027-03-01");
  });

  it("passes an ISO date through and labels it with its weekday", () => {
    expect(readTypedDate("2026-09-05", today, "en-US")).toEqual({
      canonical: "2026-09-05",
      label: "Sat, Sep 5",
    });
  });

  it.each(["", "xx", "13/45", "2026-02-30", "tomorrow"])("leaves %j alone", (raw) => {
    expect(readTypedDate(raw, today, "en-US")).toBeNull();
  });
});

describe("readTypedPhone", () => {
  it.each([
    ["3055550142", "+1 305 555 0142"],
    ["(305) 555-0142", "+1 305 555 0142"],
    ["305.555.0142", "+1 305 555 0142"],
    ["1 305 555 0142", "+1 305 555 0142"],
    ["+1 305 555 0142", "+1 305 555 0142"],
    // Grouped only where there is a rule (#1764): the national part of a
    // non-NANP number is one unbroken run, not a guess at thirds.
    ["+44 20 7946 0958", "+44 2079460958"],
  ])("reads %j in a US shop as %s", (raw, canonical) => {
    expect(readTypedPhone(raw, "US")).toEqual({ canonical, label: canonical });
  });

  it("uses the shop's own country for a national number", () => {
    expect(readTypedPhone("987 123 4567", "MX")?.canonical).toBe("+52 9871234567");
    expect(readTypedPhone("07700 900123", "GB")?.canonical).toBe("+44 7700900123");
  });

  it("leaves a non-NANP national part unbroken rather than guessing at threes", () => {
    // The two readings issue #1764 was filed on, and what each used to print.
    //
    // A UK mobile: `+44 770 090 0123` under the old thirds, where a British
    // staffer reads `+44 7700 900123`. Unbroken is not that grouping either,
    // but it is not a *wrong* one — and since #1712 this also groups
    // `people.phone` on staff surfaces, read aloud with the diver at the
    // counter, where a wrong reading has nowhere to be caught.
    expect(readTypedPhone("+447700900123", "US")?.canonical).toBe("+44 7700900123");
    // A Mexican number carrying the historic mobile `1`, which the thirds
    // printed as four groups and a stray pair: `+52 199 812 345 67`.
    expect(readTypedPhone("+5219981234567", "US")?.canonical).toBe("+52 19981234567");
  });

  it.each(["", "555", "abc", "12345678901234567"])("leaves %j alone", (raw) => {
    expect(readTypedPhone(raw, "US")).toBeNull();
  });

  it("leaves a national number alone when the shop has no country", () => {
    expect(readTypedPhone("3055550142", null)).toBeNull();
    expect(readTypedPhone("+1 305 555 0142", null)?.canonical).toBe("+1 305 555 0142");
  });
});

/**
 * `people.phone` holds E.164 (`storedPhone`, src/db/people/person-phone.ts), so every
 * staff surface that prints the column prints one unbroken run of digits until
 * this groups it (#1712). A North American number, a number from anywhere else,
 * and a stored string that is not E.164 at all — the last shown exactly as
 * stored, because the rows that are not E.164 are the ones no writer could
 * resolve, and a staffer reading a number aloud must be given the one on file.
 */
describe("displayStoredPhone", () => {
  it.each([
    ["+13055550142", "+1 305 555 0142"],
    ["+12125550142", "+1 212 555 0142"],
    ["+529871234567", "+52 9871234567"],
    ["+442079460018", "+44 2079460018"],
    ["+34612345678", "+34 612345678"],
  ])("groups the stored %j as %s", (stored, grouped) => {
    expect(displayStoredPhone(stored)).toBe(grouped);
  });

  it.each([
    // A national number typed where DiveDay had no calling code to put in
    // front of it, and so was stored as typed (`phoneForStorage`, src/lib/people/phone.ts).
    "3055550142",
    "555-0142",
    // The two that must survive untouched: an extension, whose digits are not
    // part of the number, and a note. Grouping either would put a wrong number
    // in front of the staffer dialling it.
    "+1 305 555 0142 x21",
    "305-555-0142 ext 21",
    "ask at the desk",
  ])("shows the stored %j exactly as stored", (stored) => {
    expect(displayStoredPhone(stored)).toBe(stored);
  });

  it("says nothing for a row with no number on file", () => {
    expect(displayStoredPhone(null)).toBe("");
    expect(displayStoredPhone(undefined)).toBe("");
    expect(displayStoredPhone("  ")).toBe("");
  });
});

/**
 * **A number beside other facts is one unit** (pixel-craft class 8, K-450). A
 * contact line joins the email and the number, and with ordinary spaces a
 * narrow column broke inside the number: "+1 305 555" over "0110" is a
 * different number to somebody dialling it off the screen. The line may still
 * break at its separator or inside the email; a note stored where a number
 * should be keeps its spaces, because it is words.
 */
describe("displayStoredPhoneWhole", () => {
  it.each([
    ["+13055550142", "+1\u00a0305\u00a0555\u00a00142"],
    ["+529871234567", "+52\u00a09871234567"],
    ["+1 305 555 0142 x21", "+1\u00a0305\u00a0555\u00a00142\u00a0x21"],
    ["305-555-0142 ext 21", "305-555-0142\u00a0ext\u00a021"],
  ])("holds the stored %j together", (stored, whole) => {
    expect(displayStoredPhoneWhole(stored)).toBe(whole);
    expect(whole.replaceAll("\u00a0", " ")).toBe(displayStoredPhone(stored));
  });

  it("leaves a note in the phone column free to wrap", () => {
    expect(displayStoredPhoneWhole("ask at the desk")).toBe("ask at the desk");
  });

  it("says nothing for a row with no number on file", () => {
    expect(displayStoredPhoneWhole(null)).toBe("");
    expect(displayStoredPhoneWhole("  ")).toBe("");
  });

  /**
   * The diver sheet's subtitle was fixed on its own, and the check-in queue,
   * the merge prompt and the three name-match prompts kept the same join with
   * ordinary spaces. Any list a number is joined into takes the whole reading.
   */
  it("is what every surface that joins a number to other facts shows", () => {
    const src = path.join(import.meta.dirname, "..", "..");
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return files(full);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
      });
    const offenders = [...files(path.join(src, "app")), ...files(path.join(src, "components"))]
      .filter((file) => /\[[^\]]*\bdisplayStoredPhone\(/.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(src, file));
    expect(offenders).toEqual([]);
  });
});

describe("readTypedName", () => {
  it.each([
    ["SHARMA, PRIYA", "Priya Sharma"],
    ["Sharma, Priya", "Priya Sharma"],
    ["PRIYA SHARMA", "Priya Sharma"],
    ["O'BRIEN, EMMET", "Emmet O'Brien"],
    ["MARIE-CLAIRE DUBOIS", "Marie-Claire Dubois"],
  ])("turns %j around into %s", (raw, canonical) => {
    expect(readTypedName(raw)).toEqual({ canonical, label: canonical });
  });

  it.each(["van der Berg", "McKay", "Priya Sharma", "", "A"])(
    "leaves a name typed in mixed case exactly as typed (%j)",
    (raw) => {
      expect(readTypedName(raw)).toBeNull();
    },
  );
});

describe("readTypedMoney", () => {
  it.each([
    ["95", "95", "$95"],
    ["$95", "95", "$95"],
    ["95.00", "95", "$95"],
    ["62.50", "62.5", "$62.50"],
    ["1,250", "1250", "$1,250"],
  ])("reads %j as %s (%s)", (raw, canonical, label) => {
    expect(readTypedMoney(raw, "usd", "en-US")).toEqual({ canonical, label });
  });

  it("reads a Spanish decimal comma in euros", () => {
    expect(readTypedMoney("62,50", "eur", "es-ES")?.canonical).toBe("62.5");
    expect(readTypedMoney("95 €", "eur", "es-ES")?.canonical).toBe("95");
  });

  it("keeps a zero-decimal currency whole", () => {
    expect(readTypedMoney("5000", "jpy", "en-US")?.canonical).toBe("5000");
  });

  it.each(["", "free", "-5", "99999999"])("leaves %j alone", (raw) => {
    expect(readTypedMoney(raw, "usd")).toBeNull();
  });
});

describe("the never-list", () => {
  it.each([
    "cardNumber",
    "capacity",
    "headCount",
    "tankPressure",
    "o2Percent",
    "maxDepth",
    "medicalAnswer3",
    "questionnaireQ1",
    "emergencyContactName",
    "emergencyContactPhone",
  ])("refuses %s", (name) => {
    expect(isNeverForgivingFieldName(name)).toBe(true);
  });

  it.each(["phone", "fullName", "startTime", "priceDollars"])("allows %s", (name) => {
    expect(isNeverForgivingFieldName(name)).toBe(false);
  });
});
