import { describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { blockerLabelCopy } from "@/i18n/today-labels";
import { blockerFixFor } from "@/lib/boarding/blockers";
import type {
  ReadinessBlocker,
  ReadinessBlockerCode,
  ReadinessBlockerParams,
} from "@/lib/boarding/readiness";
import { READINESS_BLOCKERS } from "@/lib/boarding/readiness-blocker-codes";
import { resolveCopy } from "@/lib/platform/copy";
import { keysOf } from "@/lib/platform/typed-record";
import { nowDate } from "@/lib/time/clock";
import { diverBlockerAction } from "./index";

const t = staffTranslator("en-US");
const words = (fix: ReturnType<typeof blockerFixFor>) =>
  fix ? resolveCopy(t, blockerLabelCopy(fix.label)) : null;

const ctx = {
  shopSlug: "reef-co",
  tripId: "trip-1",
  personId: "person-1",
  bookingId: "booking-1",
  fullName: "Priya Sharma",
};

describe("blockerFixFor and diverBlockerAction agree on every blocker code", () => {
  const codes = keysOf(READINESS_BLOCKERS);

  /**
   * The codes whose sentence interpolates a value. Only Today renders that
   * sentence (as the row's detail), but a blocker built without its params
   * throws inside the translator, so the fixture has to be honest about which
   * codes carry what — see `readinessBlockerText`, `src/i18n/readiness-labels.ts`.
   */
  const PARAMS: Partial<Record<ReadinessBlockerCode, ReadinessBlockerParams>> = {
    certification_insufficient: { requiredLevel: "advanced_open_water" },
    certification_in_training: { requiredLevel: "advanced_open_water" },
    specialty_missing: { specialty: "deep" },
    specialty_pending: { specialty: "deep" },
    specialty_import_unconfirmed: { specialty: "deep" },
    under_minimum_age: { age: 11, minimumAge: 12 },
  };

  it.each(codes)("%s points both surfaces at one destination", (code) => {
    const params = PARAMS[code];
    const blockers: ReadinessBlocker[] = [params ? { code, params } : { code }];
    const fix = blockerFixFor(blockers, ctx);
    const action = diverBlockerAction(
      {
        bookingId: ctx.bookingId,
        personId: ctx.personId,
        fullName: ctx.fullName,
        tripId: ctx.tripId,
        tripTitle: "Morning two-tank",
        startsAt: nowDate(),
        blockers,
      },
      ctx.shopSlug,
      nowDate(),
      staffTranslator("en-US"),
    );

    expect(fix).not.toBeNull();
    expect(action).not.toBeNull();
    expect(fix?.href).toBe(action?.href);
    expect(words(fix)).toBe(action?.actionLabel);
    expect(fix?.sendsWaiver).toBe(action?.waiver !== undefined);
  });

  it("returns null from both when nothing blocks the diver", () => {
    expect(blockerFixFor([], ctx)).toBeNull();
    expect(
      diverBlockerAction(
        {
          bookingId: ctx.bookingId,
          personId: ctx.personId,
          fullName: ctx.fullName,
          tripId: ctx.tripId,
          tripTitle: "Morning two-tank",
          startsAt: nowDate(),
          blockers: [],
        },
        ctx.shopSlug,
        nowDate(),
        staffTranslator("en-US"),
      ),
    ).toBeNull();
  });
});
