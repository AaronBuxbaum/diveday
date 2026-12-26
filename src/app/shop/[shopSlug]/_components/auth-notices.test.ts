import { describe, expect, it } from "vitest";
import { counterLimitWords, type StaffWords, sayWords } from "@/i18n/shared-sentences";
import { staffTranslator } from "@/i18n/staff-messages";
import { NOTICE_KEYS as DIVER_NOTICE_KEYS } from "@/lib/people/diver-notices";
import {
  LANDED_REFUSAL_NOTICES,
  type LandedRefusalNotice,
  TODAY_REFUSAL_NOTICES,
} from "@/lib/platform/staff-notices";
import { ORDERS_INDEX_NOTICES } from "../orders/_lib/orders-index-notices";
import { NOTICES as ORDER_DETAIL_NOTICES } from "../orders/[id]/order-detail-keys";
import { PULSE_NOTICES } from "../reviews/_components/review-page-copy";
import { BLOWOUT_NOTICES } from "../trips/[id]/_components/blowout/BlowoutPageBody";
import { TRIP_NOTICE_KEYS } from "../trips/[id]/_components/trip-notice-resolution";
import { AUTH_NOTICES } from "./auth-notices";

/**
 * **A staff refusal code always has words**. `requireShopSurface` types `refusal.notice` to
 * `TodayRefusalNotice | LandedRefusalNotice`; these tests are the runtime half of that promise, so
 * a code added to either list without a sentence fails here rather than rendering a blank banner.
 */

describe("the refusals that land on Today", () => {
  it("map exactly the listed codes, no more and no fewer", () => {
    expect(Object.keys(AUTH_NOTICES).sort()).toEqual([...TODAY_REFUSAL_NOTICES].sort());
  });

  for (const locale of ["en-US", "es-ES"] as const) {
    it(`say a sentence for every code in ${locale}`, () => {
      const t = staffTranslator(locale);
      for (const code of TODAY_REFUSAL_NOTICES) {
        const words = sayWords(t, AUTH_NOTICES[code]);
        expect(words.length, code).toBeGreaterThan(10);
        expect(words, code).not.toMatch(/^[a-z]+(\.[A-Za-z]+)+$/);
      }
    });
  }
});

const LANDED_ON: Record<LandedRefusalNotice, Record<string, Partial<StaffWords>>> = {
  "not-authorized": TRIP_NOTICE_KEYS,
  "dispute-not-authorized": ORDER_DETAIL_NOTICES,
  "refund-not-authorized": BLOWOUT_NOTICES,
  "void-failed": ORDER_DETAIL_NOTICES,
  "not-authorized-refund": ORDERS_INDEX_NOTICES,
  "not-authorized-merge": DIVER_NOTICE_KEYS,
  "not-authorized-delete": DIVER_NOTICE_KEYS,
  "not-authorized-erase": DIVER_NOTICE_KEYS,
  "not-authorized-guardian-email": DIVER_NOTICE_KEYS,
  "not-authorized-fit": DIVER_NOTICE_KEYS,
  "pulse-not-authorized": PULSE_NOTICES,
  "bill-not-authorized": { "bill-not-authorized": counterLimitWords("bill") },
  "earlier-not-owner": { "earlier-not-owner": { key: "integrations.notice.earlier-not-owner" } },
  "void-not-authorized": ORDER_DETAIL_NOTICES,
  "local-order-invalid": ORDERS_INDEX_NOTICES,
  "drill-invalid": { "drill-invalid": { key: "incidents.safety.drills.invalid" } },
  "drysuit-experience-not-authorized": DIVER_NOTICE_KEYS,
};

describe("the refusals that name a landing", () => {
  it("are each worded as a key of some surface's own notice map (staff pages or src/lib)", () => {
    expect(Object.keys(LANDED_ON).sort()).toEqual([...LANDED_REFUSAL_NOTICES].sort());
    for (const locale of ["en-US", "es-ES"] as const) {
      const t = staffTranslator(locale);
      for (const code of LANDED_REFUSAL_NOTICES) {
        const entry = LANDED_ON[code][code];
        expect([code, entry === undefined]).toEqual([code, false]);
        const words = entry?.key ? t(entry.key, entry.values) : "";
        expect([code, locale, words.length > 10, words === entry?.key]).toEqual([
          code,
          locale,
          true,
          false,
        ]);
      }
    }
  });
});
