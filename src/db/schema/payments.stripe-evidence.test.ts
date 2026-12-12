import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { seededShopContext } from "@/test/db";

describe("booking_payment_events_stripe_capture_evidence", () => {
  it("refuses a captured Stripe payment with no amount, the state the cancellation refund throws on", async () => {
    const { db } = await seededShopContext();
    const failure = await db
      .execute(
        sql`insert into booking_payment_events (shop_id, booking_id, status, currency, provider, provider_ref, operation, manual_held_cents, occurred_at)
          select shop_id, id, 'paid', 'usd', 'stripe', 'cs_evidence', 'manual_mark', 0, now() from bookings limit 1`,
      )
      .then(
        () => null,
        (error: { cause?: { constraint?: string; message?: string } }) => error,
      );
    expect(failure?.cause?.constraint ?? failure?.cause?.message).toBe(
      "booking_payment_events_stripe_capture_evidence",
    );
  });
});
