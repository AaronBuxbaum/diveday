import { describe, expect, it } from "vitest";
import { ACTIVITY_CODES, activityParams, isActivityCode } from "@/lib/records/activity";
import { SHOP_ACTIVITY_KINDS } from "@/lib/shop-setup/shop-activity";
import { activityLine, shopActivityLineText } from "./activity-labels";
import { staffTranslator } from "./staff-messages";

/**
 * **The union and the bundles, held together.**
 *
 * `src/lib/records/activity.ts` closes the set of things the trail can say; the bundles
 * carry the sentences. A code with no sentence renders as a raw key on a shop's
 * screen, and a sentence with no code is copy nobody will ever read — so both
 * directions are checked here, in both languages, which is the whole reason the
 * column can be `text` rather than an enum.
 */
describe("activity lines", () => {
  const NAMES = {
    actor: "Marisol Vega",
    diver: "Priya Sharma",
    crew: "Diego Marín",
    provider: "zapier",
    count: "12",
    since: "2026-09-01",
    evaluated: "2026-08-20",
    referred: "2026-07-18",
    signed: "2026-10-16",
    boat: "Reef Runner",
    field: "inspectionDueOn",
    to: "none",
    fromBoat: "Reef Runner",
    toBoat: "Blue Horizon",
    hasFromBoat: "yes",
    hasToBoat: "yes",
    snapshot: "refreshed",
    merged: "Priya S. Sharma",
  };

  // Records review 2: the paper line names the field and both values.
  it.each([
    [
      "en-US",
      "Marisol Vega changed Reef Runner’s inspection due date from 2030-06-01 to not recorded",
    ],
    [
      "es-ES",
      "Marisol Vega cambió la fecha de la inspección de Reef Runner de 2030-06-01 a sin registrar",
    ],
  ])("words a boat paper change in %s", (locale, expected) => {
    expect(
      activityLine(staffTranslator(locale), {
        code: "boat_papers_changed",
        params: {
          actor: "Marisol Vega",
          boat: "Reef Runner",
          field: "inspectionDueOn",
          from: "2030-06-01",
          to: "none",
        },
      }),
    ).toBe(expected);
  });

  it.each(["en-US", "es-ES"])("words every code in %s", (locale) => {
    const t = staffTranslator(locale);

    for (const code of ACTIVITY_CODES) {
      // `reason` is read by one sentence — the refused no-show undo — and
      // passing it everywhere costs nothing: an ICU select over a parameter a
      // message does not mention is unused.
      const line = activityLine(t, {
        code,
        params: {
          ...NAMES,
          reason: "trip_full",
          from: "diver",
          type: "snorkeler",
          certCheck: "cleared",
          cleared: "",
          atSea: "yes",
          form: "Medical statement",
          marked: "yes",
          course: "Advanced Open Water",
          formsOwed: "yes",
          cardType: "nitrox",
          dive: "2",
        },
      });
      expect(line.trim(), code).not.toBe("");
      // A missing key renders as the key itself, which is the failure this
      // catches: a code added to the union and to neither bundle.
      expect(line, code).not.toContain(`activity.line.${code}`);
      // And no placeholder survives unfilled.
      expect(line, code).not.toMatch(/\{[a-z]/i);
    }
  });

  it.each(["en-US", "es-ES"])(
    "keeps a hull literally named none distinct from an absent hull in %s",
    (locale) => {
      const t = staffTranslator(locale);
      const params = {
        actor: "Marisol Vega",
        fromBoat: "none",
        toBoat: "Blue Horizon",
        hasFromBoat: "yes",
        hasToBoat: "yes",
        snapshot: "refreshed",
      };
      const named = activityLine(t, { code: "departure_boat_changed", params });
      const absent = activityLine(t, {
        code: "departure_boat_changed",
        params: { ...params, fromBoat: "", hasFromBoat: "no" },
      });
      expect(named).toContain("none");
      expect(named).not.toEqual(absent);
      expect(named).toContain("Blue Horizon");
    },
  );

  /**
   * The two limits that can refuse an undo ask for different next acts — find
   * the diver another boat, or find the session another instructor — so the
   * line has to say which one refused, in both languages.
   */
  it.each(["en-US", "es-ES"])("says which limit refused a no-show undo in %s", (locale) => {
    const t = staffTranslator(locale);
    const line = (reason: string) =>
      activityLine(t, { code: "booking_no_show_undo_refused", params: { ...NAMES, reason } });

    expect(line("trip_full")).not.toBe(line("course_ratio_full"));
    for (const reason of ["trip_full", "course_ratio_full"]) {
      expect(line(reason)).toContain(NAMES.actor);
      expect(line(reason)).toContain(NAMES.diver);
    }
  });

  /**
   * The column is text, so a row written by a newer build can be read by an
   * older one for the seconds a deploy takes. One honest sentence beats a raw
   * code on screen, and beats a throw taking a diver record down over one row
   * of history.
   */
  it("answers an unknown code with a sentence rather than the code", () => {
    const t = staffTranslator("en-US");
    const line = activityLine(t, { code: "something_a_later_build_writes", params: {} });

    expect(line).not.toContain("something_a_later_build_writes");
    expect(line.trim()).not.toBe("");
  });

  /**
   * A writer that omits a name is a compile error, so this is about the row
   * that reaches the renderer anyway. `translatorOnError` makes that loud
   * outside production on purpose — the alternative is a sentence with a gap in
   * it that no test and no dev server ever reports.
   */
  it("is loud rather than quiet about a payload missing a name", () => {
    const t = staffTranslator("en-US");

    expect(() =>
      activityLine(t, { code: "note_added", params: { actor: "Dana Reyes" } }),
    ).toThrow();
  });

  it("reads only string names out of a stored payload", () => {
    // Postgres hands back whatever was written, so the renderer reads through
    // `activityParams` rather than trusting the column's type.
    expect(activityParams({ actor: "Sal", count: 3, nested: { x: 1 } })).toEqual({ actor: "Sal" });
    expect(activityParams(null)).toEqual({});
    expect(activityParams(["Sal"])).toEqual({});
    expect(activityParams("Sal")).toEqual({});
  });

  it("knows its own codes and nothing else", () => {
    for (const code of ACTIVITY_CODES) expect(isActivityCode(code)).toBe(true);
    expect(isActivityCode("message")).toBe(false);
    expect(isActivityCode("")).toBe(false);
  });
});

describe("shop activity log lines", () => {
  it.each(["en-US", "es-ES"])("words the review and plan-change trails in %s", (locale) => {
    const t = staffTranslator(locale);
    for (const [source, code] of [
      ["review", "published"],
      ["review", "hidden"],
      ["trip_change", "meeting_point"],
      ["trip_change", "conditions"],
    ] as const) {
      const line = shopActivityLineText(t, {
        source,
        code,
        params: {},
        actorName: "Marisol Vega",
      });
      expect(line, code).toContain("Marisol Vega");
      expect(line, code).not.toMatch(/[{}]|activity\./);
    }
  });

  it("names nobody it was not given, and survives a code it does not know", () => {
    const t = staffTranslator("en-US");
    expect(
      shopActivityLineText(t, { source: "review", code: "hidden", params: {}, actorName: null }),
    ).toBe("Someone hid a review");
    expect(
      shopActivityLineText(t, { source: "trip_change", code: "boat", params: {}, actorName: "A" }),
    ).toBe(t("activity.unknown"));
  });

  it.each(["en-US", "es-ES"])("words every kind in %s", (locale) => {
    const t = staffTranslator(locale);
    for (const kind of SHOP_ACTIVITY_KINDS) {
      expect(t(`activity.log.kind.${kind}`)).not.toContain("activity.log");
    }
  });
});
