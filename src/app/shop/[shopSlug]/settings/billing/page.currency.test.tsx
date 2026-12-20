import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SectionCard } from "@/components/ui/card";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { STAFF_MESSAGES } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { findElements } from "@/test/jsx-inspect";
import { seedCollectionBilling } from "@/test/shop-facts/collection-billing";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";
import BillingSettingsPage from "./page";

const COPY = STAFF_MESSAGES["en-US"].billing;

afterEach(() => {
  vi.unstubAllEnvs();
});

function configure(percentPrices: string) {
  vi.stubEnv("BILLING_STRIPE_SECRET_KEY", "sk_test_billing");
  vi.stubEnv("BILLING_STRIPE_WEBHOOK_SECRET", "whsec_billing");
  vi.stubEnv("BILLING_STRIPE_PRICE_ID", "price_monthly");
  vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_ID", "price_metered");
  vi.stubEnv("BILLING_STRIPE_PERCENT_PRICE_IDS", percentPrices);
  vi.stubEnv("BILLING_STRIPE_PERCENT_METER_EVENT", "diveday_fee_cents");
  vi.stubEnv("PRICING_BASIS_POINTS", "300");
}

async function rendered() {
  const shop = await getShopBySlug(ctx.db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  const personId = await seededStaffPersonId(ctx.db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(personId, { claims: { roles: ["owner", "manager"] } });
  const tree = await BillingSettingsPage({
    params: Promise.resolve({ shopSlug: "blue-mantis" }),
    searchParams: Promise.resolve({}),
  });
  const [card] = findElements<{ description?: unknown }>(tree, SectionCard);
  return {
    shop,
    personId,
    description: (card as ReactElement<{ description?: unknown }>).props.description,
    lines: findElements<{ children?: unknown }>(tree, "p").map((p) => String(p.props.children)),
  };
}

describe("the Billing page for a shop whose one currency is not dollars", () => {
  it("bills its fee in yen with no word about the currency", async () => {
    configure("jpy:price_metered_jpy");
    const { shop, personId } = await rendered();
    await seedCollectionBilling(ctx.db, shop, personId, nowDate());

    const { description, lines } = await rendered();

    expect(description).toBeUndefined();
    expect(lines.some((line) => line.includes("¥7,000"))).toBe(true);
    expect(lines.some((line) => /currenc|conver/i.test(line))).toBe(false);
  });

  it("says plainly that billing for its plan is not on while its currency has no price", async () => {
    configure("eur:price_metered_eur");
    const { shop, personId } = await rendered();
    await seedCollectionBilling(ctx.db, shop, personId, nowDate());

    const { description, lines } = await rendered();

    expect(description).toBe(COPY.plan.percentNotConfigured);
    expect(lines.some((line) => line.includes("¥7,000"))).toBe(true);
  });
});
