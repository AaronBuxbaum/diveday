// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { signInAtFakeGate } from "@/test/fake-session";
import { redirectedTo } from "@/test/harness";
import { SENTINEL_DB } from "@/test/sentinel-db";
import { saveBuddyCreditAction } from "./money-actions";

const mocks = vi.hoisted(() => ({
  getShopById: vi.fn(),
  setShopPassThroughFee: vi.fn(),
  setShopBuddyCredit: vi.fn(),
  managePaymentSettings: vi.fn(async () => true),
}));

vi.mock("@/db/shop-setup/shops", () => ({
  getShopById: mocks.getShopById,
  setShopPassThroughFee: mocks.setShopPassThroughFee,
  setShopBuddyCredit: mocks.setShopBuddyCredit,
}));
vi.mock("@/db/accounts/authz", () => ({
  canPerson: vi.fn(async (_db: unknown, _shopId: string, _personId: string, permission: string) =>
    permission === "managePaymentSettings" ? mocks.managePaymentSettings() : true,
  ),
}));

const shop = {
  id: "11111111-1111-4111-8111-111111111111",
  slug: "reef-life",
  currency: "usd",
};
const settingsPath = shopPath(shop.slug, "settings");
const extra = { saved: "buddyCredit" };

function creditForm(amount: string) {
  const form = new FormData();
  form.set("buddyCreditAmount", amount);
  return form;
}

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  vi.clearAllMocks();
  mocks.getShopById.mockResolvedValue(shop);
  signInAtFakeGate("captain", {
    personId: "22222222-2222-4222-8222-222222222222",
    shop: { id: shop.id, slug: shop.slug },
  });
});

describe("saveBuddyCreditAction", () => {
  it.each([
    ["25", 2_500],
    ["", 0],
    ["0", 0],
  ])("saves %j as %i cents", async (amount, cents) => {
    const to = await redirectedTo(() => saveBuddyCreditAction(creditForm(amount)));
    expect(to).toBe(noticeUrl(settingsPath, "buddy-credit-saved", extra));
    expect(mocks.setShopBuddyCredit).toHaveBeenCalledWith(expect.anything(), shop.id, cents);
  });

  it.each(["-5", "lots", "10000.01"])("refuses %j and saves nothing", async (amount) => {
    const to = await redirectedTo(() => saveBuddyCreditAction(creditForm(amount)));
    expect(to).toBe(noticeUrl(settingsPath, "buddy-credit-invalid", extra));
    expect(mocks.setShopBuddyCredit).not.toHaveBeenCalled();
  });

  it("is refused to staff who may not manage payments", async () => {
    mocks.managePaymentSettings.mockResolvedValueOnce(false);
    const to = await redirectedTo(() => saveBuddyCreditAction(creditForm("25")));
    expect(to).toBe(noticeUrl(settingsPath, "not-authorized"));
    expect(mocks.setShopBuddyCredit).not.toHaveBeenCalled();
  });
});
