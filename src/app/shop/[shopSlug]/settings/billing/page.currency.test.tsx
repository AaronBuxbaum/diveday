import { afterEach, describe, expect, it, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { STAFF_MESSAGES } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { findElements } from "@/test/jsx-inspect";
import { nextHeadersStub } from "@/test/next-headers";
import { seedCollectionBilling } from "@/test/shop-facts/collection-billing";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn<() => Promise<DiveDaySession | null>>() }));
vi.mock("next/headers", () => nextHeadersStub());

const { getDb } = await import("@/db/client");
const authModule = (await import("@/db/accounts/auth")) as unknown as {
  auth: ReturnType<typeof vi.fn<() => Promise<DiveDaySession | null>>>;
};
const BillingSettingsPage = (await import("./page")).default;

const COPY = STAFF_MESSAGES["en-US"].billing;

afterEach(() => {
  vi.unstubAllEnvs();
});

async function renderedLines() {
  const shop = await getShopBySlug(ctx.db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  const personId = await seededStaffPersonId(ctx.db, shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(getDb).mockResolvedValue(ctx.db);
  vi.mocked(authModule.auth).mockResolvedValue({
    user: {
      personId,
      shopId: shop.id,
      shopSlug: "blue-mantis",
      name: "Dana Reyes",
      email: SEEDED_OWNER_EMAIL,
      roles: ["owner", "manager"],
    },
  });
  const tree = await BillingSettingsPage({
    params: Promise.resolve({ shopSlug: "blue-mantis" }),
    searchParams: Promise.resolve({}),
  });
  return {
    shop,
    personId,
    lines: findElements<{ children?: unknown }>(tree, "p").map((p) => p.props.children),
  };
}

describe("the Billing page for a shop whose one currency is not dollars", () => {
  it("says once that automatic billing does not cover the currency", async () => {
    vi.stubEnv("BILLING_STRIPE_SECRET_KEY", "sk_test_billing");
    vi.stubEnv("BILLING_STRIPE_WEBHOOK_SECRET", "whsec_billing");
    vi.stubEnv("BILLING_STRIPE_PRICE_ID", "price_monthly");
    vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_ID", "price_metered");
    vi.stubEnv("BILLING_STRIPE_PERCENT_METER_EVENT", "diveday_fee_cents");
    vi.stubEnv("PRICING_BASIS_POINTS", "300");
    const { shop, personId } = await renderedLines();
    await seedCollectionBilling(ctx.db, shop, personId, nowDate());

    const { lines } = await renderedLines();

    expect(lines.filter((line) => line === COPY.plan.currencyNotConfigured)).toHaveLength(1);
    expect(lines.some((line) => String(line).includes("¥7,000"))).toBe(true);
  });
});
