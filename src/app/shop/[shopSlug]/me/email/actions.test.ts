// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireStaffSession } from "@/features/accounts/session";
import { setSeatSoldEmailChoice } from "@/features/bookings/seat-sold-alerts";
import { setAfterHoursPingChoice } from "@/features/messages/desk-pings";
import { setWeeklyDigestChoice } from "@/features/reports/weekly-digest/store";
import { setAfterHoursPingAction, setSeatSoldEmailAction, setWeeklyDigestAction } from "./actions";
import "@/test/harness";
import { getDb } from "@/db/client";

/**
 * A Server Action's arguments come off the wire whatever its signature says, so `wanted` is checked
 * to be a real boolean before it reaches the row: a string "false" is truthy, and a stored
 * non-boolean would read back as neither answer.
 */

vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));
vi.mock("@/features/reports/weekly-digest/store", () => ({
  setWeeklyDigestChoice: vi.fn(),
}));
vi.mock("@/features/bookings/seat-sold-alerts", () => ({
  setSeatSoldEmailChoice: vi.fn(),
}));
vi.mock("@/features/messages/desk-pings", () => ({
  setAfterHoursPingChoice: vi.fn(),
}));

const SHOP_ID = "11111111-1111-4111-8111-111111111111";
const PERSON_ID = "22222222-2222-4222-8222-222222222222";

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue({} as never);
  vi.mocked(setWeeklyDigestChoice).mockReset();
  vi.mocked(setAfterHoursPingChoice).mockReset();
  vi.mocked(setSeatSoldEmailChoice).mockReset();
  vi.mocked(requireStaffSession).mockResolvedValue({
    user: { shopId: SHOP_ID, shopSlug: "reef-life", personId: PERSON_ID },
  } as never);
});

describe("setWeeklyDigestAction", () => {
  it.each([true, false])("records %s as the signed-in staffer's own answer", async (wanted) => {
    await setWeeklyDigestAction(wanted);
    expect(setWeeklyDigestChoice).toHaveBeenCalledWith(
      {},
      { shopId: SHOP_ID, personId: PERSON_ID, wanted },
    );
  });

  it.each([["false"], ["true"], [1], [null], [undefined], [{}]])(
    "refuses %j without writing",
    async (wanted) => {
      await setWeeklyDigestAction(wanted as never);
      expect(setWeeklyDigestChoice).not.toHaveBeenCalled();
    },
  );
});

describe("setAfterHoursPingAction", () => {
  it.each([true, false])("records %s as the signed-in staffer's own answer", async (wanted) => {
    await setAfterHoursPingAction(wanted);
    expect(setAfterHoursPingChoice).toHaveBeenCalledWith(
      {},
      { shopId: SHOP_ID, personId: PERSON_ID, wanted },
    );
  });

  it.each([["false"], ["true"], [1], [null], [undefined], [{}]])(
    "refuses %j without writing",
    async (wanted) => {
      await setAfterHoursPingAction(wanted as never);
      expect(setAfterHoursPingChoice).not.toHaveBeenCalled();
    },
  );
});

describe("setSeatSoldEmailAction", () => {
  it.each([true, false])("records %s as the signed-in staffer's own answer", async (wanted) => {
    await setSeatSoldEmailAction(wanted);
    expect(setSeatSoldEmailChoice).toHaveBeenCalledWith(
      {},
      { shopId: SHOP_ID, personId: PERSON_ID, wanted },
    );
  });

  it.each([["false"], [1], [null]])("refuses %j without writing", async (wanted) => {
    await setSeatSoldEmailAction(wanted as never);
    expect(setSeatSoldEmailChoice).not.toHaveBeenCalled();
  });
});
