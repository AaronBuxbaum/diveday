import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { shopByIdCached } from "@/db/shop-setup/shops";
import { signInAtFakeGate } from "@/test/fake-session";
import { SENTINEL_DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import "@/test/harness";
import { staffTranslator } from "@/i18n/staff-messages";
import {
  markMissingSubjectFoundAction,
  raiseMissingDiverAlertAction,
  startMissingDiverReportAction,
} from "./actions";

const thrown = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error("Failed query: params: Ana Reyes");
  }),
);

vi.mock("@/db/safety/missing-diver-report", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/safety/missing-diver-report")>()),
  startMissingDiverReport: thrown,
  raiseMissingDiverAlert: thrown,
  markMissingSubjectFound: thrown,
}));
vi.mock("@/db/shop-setup/shops", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/shop-setup/shops")>()),
  shopByIdCached: vi.fn(),
}));

const SHOP_ID = "00000000-0000-4000-8000-000000000001";
const tripId = "00000000-0000-4000-8000-0000000000aa";
const t = staffTranslator("en-US");
const errors = vi.spyOn(console, "error");

beforeEach(() => {
  errors.mockReset().mockImplementation(() => {});
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  vi.mocked(shopByIdCached)
    .mockReset()
    .mockResolvedValueOnce(aShop({ id: SHOP_ID, defaultLocale: "en-US" }))
    .mockRejectedValue(new Error("the shop read also fails after the write"));
  signInAtFakeGate("captain", {
    personId: "00000000-0000-4000-8000-0000000000c1",
    shop: { id: SHOP_ID, slug: "blue-mantis" },
  });
});

describe("a missing-diver write that throws", () => {
  it.each([
    ["missing_diver_report", startMissingDiverReportAction, t("incidents.missingDiver.failed")],
    ["missing_diver_alert", raiseMissingDiverAlertAction, t("incidents.missingDiver.alertFailed")],
    ["missing_diver_found", markMissingSubjectFoundAction, t("incidents.missingDiver.foundFailed")],
  ])(
    "%s says so with the shop unreadable after the write, and leaves one safety line",
    async (action, tap, message) => {
      const form = new FormData();
      form.set("bookingId", "00000000-0000-4000-8000-0000000000b1");
      await expect(tap({ tripId }, null, form)).resolves.toEqual({ message });
      expect(errors).toHaveBeenCalledOnce();
      const line = String(errors.mock.calls[0]?.[0]);
      expect(JSON.parse(line)).toMatchObject({
        event: "safety_action.failed",
        action,
        shopId: SHOP_ID,
        tripId,
      });
      expect(line).not.toContain("Ana");
    },
  );
});
