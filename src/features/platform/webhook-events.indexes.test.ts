import { describe, expect, it } from "vitest";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { claimStripeWebhookEvent } from "./webhook-events";

describe("claimStripeWebhookEvent", () => {
  it("answers a replay only for the event id's own key", async () => {
    const { db } = await seededShopContext();
    const claim = () =>
      claimStripeWebhookEvent(db, {
        id: "evt_1",
        type: "account.updated",
        account: null,
        occurredAt: nowDate(),
      });
    expect(
      await whileViolating(db, "stripe_webhook_events", "stripe_webhook_events_pkey", claim),
    ).toBe(false);
    await expect(
      whileViolating(db, "stripe_webhook_events", "people_shop_email_unique", claim),
    ).rejects.toMatchObject(thrownViolation("people_shop_email_unique"));
  });
});
