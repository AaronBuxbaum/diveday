// @vitest-environment node

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shopByIdCached } from "@/db/shop-setup/shops";
import type { ImportSummary } from "@/features/records/import";
import { commitContactImport } from "@/features/records/import/store";
import { signInAtFakeGate } from "@/test/fake-session";
import { EMPTY_DB } from "@/test/sentinel-db";
import { aShop } from "@/test/shop";
import { importContactsAction } from "./actions";
import "@/test/harness";
import { getDb } from "@/db/client";

/**
 * **An import with nothing in it is refused before anything is read or
 * written.** The contacts importer reads pasted text off its form, and an empty
 * one answers `csv_required` in the wizard's state.
 */

vi.mock("@/features/records/import/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/features/records/import/store")>();
  return {
    ...actual,
    commitContactImport: vi.fn(),
  };
});
vi.mock("@/db/accounts/authz", () => ({
  canPerson: vi.fn(async (...asked) => asked[3] === "importShopData"),
}));
vi.mock("@/db/shop-setup/shops", () => ({ shopByIdCached: vi.fn() }));

const SHOP_SLUG = "reef-life";

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
  vi.clearAllMocks();
  signInAtFakeGate("captain", {
    personId: "22222222-2222-4222-8222-222222222222",
    shop: { id: "11111111-1111-4111-8111-111111111111", slug: SHOP_SLUG },
  });
});

describe("the contacts importer", () => {
  it("asks for a CSV when none was pasted", async () => {
    for (const csv of [null, "   "]) {
      const data = new FormData();
      if (csv !== null) data.set("csv", csv);
      expect(await importContactsAction({ status: "idle" }, data)).toEqual({
        status: "error",
        code: "csv_required",
      });
    }
    expect(commitContactImport).not.toHaveBeenCalled();
  });
});

describe("the contacts importer's today", () => {
  // 20:00 UTC on Oct 22 is still Oct 22 in Key Largo and already Oct 23 on
  // Kiritimati: the same file splits differently by the shop's own day.
  const csv = [
    "customer_name,email,booking_date,tour_name,booking_id",
    "Hana Kobayashi,hana@example.com,2026-10-23,Two-tank Molasses Reef,FH-1",
  ].join("\n");

  const NOTHING_IMPORTED: ImportSummary = {
    peopleCreated: 0,
    peopleUpdated: 0,
    rowsMerged: 0,
    cardsAdded: 0,
    cardsSkippedExisting: 0,
    specialtyAdded: 0,
    specialtySkippedExisting: 0,
    cardsHeldByAnotherDiver: 0,
    nitroxAdded: 0,
    nitroxSkippedExisting: 0,
    waiversAdded: 0,
    waiversSkippedExisting: 0,
    waiversSkippedMedicalHold: 0,
    waiversSkippedNoTemplate: 0,
    waiverDocumentsFailed: 0,
    receiptDocumentsFailed: 0,
    visitsAdded: 0,
    visitsSkippedExisting: 0,
    paymentHistoryAdded: 0,
    paymentHistorySkippedExisting: 0,
    notesAdded: 0,
    sizesDeclined: 0,
    rowsSkipped: 0,
  };

  beforeEach(() => {
    vi.stubEnv("DIVEDAY_CLOCK", "2026-10-22T20:00:00Z");
    vi.mocked(commitContactImport).mockResolvedValue(NOTHING_IMPORTED);
  });
  afterEach(() => vi.unstubAllEnvs());

  async function committedRow(timezone: string) {
    vi.mocked(shopByIdCached).mockResolvedValue(aShop({ timezone }));
    const data = new FormData();
    data.set("csv", csv);
    await importContactsAction({ status: "idle" }, data);
    const prepared = vi.mocked(commitContactImport).mock.calls.at(-1)?.[2];
    return prepared?.rows[0];
  }

  it("files nothing for a booking after the shop's today", async () => {
    const row = await committedRow("America/New_York");
    expect(row?.visit).toBeNull();
    expect(row?.bookingAfterToday?.bookedFor).toBe("2026-10-23");
  });

  it("reads today in the shop's zone, not the server's", async () => {
    const row = await committedRow("Pacific/Kiritimati");
    expect(row?.visit?.visitedOn).toBe("2026-10-23");
    expect(row?.bookingAfterToday).toBeNull();
  });
});
