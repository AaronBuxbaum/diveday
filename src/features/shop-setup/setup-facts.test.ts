import { describe, expect, it } from "vitest";
import { recordSetupRequest } from "@/features/reports/funnel";
import { staffTranslator } from "@/i18n/staff-messages";
import { DEFAULT_PRICING_CONFIG } from "@/lib/money/billing/pricing-plans";
import { unseededTestDb } from "@/test/db";
import { createFirstDay } from "./first-day";
import { readShopSetupFacts } from "./setup-facts";
import { issueSetupLink } from "./setup-links";
import { createSignedUpShop } from "./shop-signup";

type Db = Awaited<ReturnType<typeof unseededTestDb>>;

/** A shop signed up the way `/onboard` does, from a request that named EVE. */
async function signedUpFromEve(db: Db, slug: string) {
  const request = await recordSetupRequest(db, {
    shopName: "Reef Line",
    region: "Key Largo",
    runsBoat: true,
    currentSystem: "shop_software",
    currentSystemGuide: "eve",
    contactName: "Ana Ruiz",
    email: `${slug}@example.test`,
    phone: null,
    source: "pricing",
    locale: "en-US",
    pricingPlan: null,
  });
  const link = await issueSetupLink(db, { setupRequestId: request.id });
  const outcome = await createSignedUpShop(
    db,
    {
      setupToken: link.token,
      shopName: "Reef Line",
      shopSlug: slug,
      timezone: "America/New_York",
      ownerName: "Ana Ruiz",
      ownerEmail: `${slug}@example.test`,
      ownerPassword: "a-long-enough-password-1",
      firstChecklistLine: staffTranslator("en-US")("settings.safetyChecklist.defaultLine"),
    },
    DEFAULT_PRICING_CONFIG,
  );
  if (!outcome.ok) throw new Error(outcome.reason);
  return outcome.shop;
}

describe("readShopSetupFacts", () => {
  it("reads a new shop as nothing done, and names the system its request came from", async () => {
    const db = await unseededTestDb();
    const shop = await signedUpFromEve(db, "setup-facts-bare");
    expect(await readShopSetupFacts(db, shop.id)).toEqual({
      publicTrip: false,
      privateTrip: null,
      hasDivers: false,
      teamInvited: false,
      switchingFrom: "eve",
    });
  });

  // desk-ops-01 (#5068): the boat typed at sign-up is a private departure, not a sale.
  it("reads the sign-up departure as private, so the trip step stays open on it", async () => {
    const db = await unseededTestDb();
    const shop = await signedUpFromEve(db, "setup-facts-boat");
    const created = await createFirstDay(db, shop, {
      boatName: "Sea Turtle",
      departure: "08:00",
      now: new Date("2026-09-01T21:00:00Z"),
    });
    if (!created) throw new Error("expected a first day");
    const facts = await readShopSetupFacts(db, shop.id);
    expect(facts.publicTrip).toBe(false);
    expect(facts.privateTrip).toEqual({ id: created.tripId, title: "Sea Turtle" });
  });
});
