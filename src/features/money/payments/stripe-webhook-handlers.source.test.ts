import { describe, expect, it } from "vitest";
import { paymentIntentToResolve } from "./stripe-webhook-handlers";
import type { StripeWebhookEvent } from "./webhook";

function event(
  type: string,
  object: Record<string, unknown>,
  account: string | null = "acct_1",
): StripeWebhookEvent {
  return {
    id: "evt_1",
    type,
    account: account ?? undefined,
    data: { object },
  };
}

describe("paymentIntentToResolve", () => {
  it.each([
    "charge.refunded",
    "charge.refund.updated",
    "charge.dispute.created",
    "charge.dispute.updated",
    "charge.dispute.closed",
  ])("names the PaymentIntent a %s event asks about", (type) => {
    expect(paymentIntentToResolve(event(type, { payment_intent: "pi_1" }))).toEqual({
      stripeAccountId: "acct_1",
      paymentIntentId: "pi_1",
    });
  });

  it.each([
    ["a bare id", "p"],
    ["an expanded PaymentIntent", { id: "p" }],
  ])("takes any non-empty id, %s of one character included", (_name, payment_intent) => {
    expect(paymentIntentToResolve(event("charge.refunded", { payment_intent }))).toEqual({
      stripeAccountId: "acct_1",
      paymentIntentId: "p",
    });
  });

  it("reads an expanded PaymentIntent as its id", () => {
    expect(
      paymentIntentToResolve(event("charge.refunded", { payment_intent: { id: "pi_2" } })),
    ).toEqual({ stripeAccountId: "acct_1", paymentIntentId: "pi_2" });
  });

  it.each([
    [
      "an event that resolves no payment",
      event("checkout.session.completed", { payment_intent: "pi_1" }),
    ],
    [
      "an event with no connected account",
      event("charge.refunded", { payment_intent: "pi_1" }, null),
    ],
    ["a charge with no PaymentIntent", event("charge.refunded", { payment_intent: null })],
    ["a malformed payload", event("charge.refunded", { payment_intent: 7 })],
  ])("names nothing for %s", (_name, input) => {
    expect(paymentIntentToResolve(input)).toBeNull();
  });
});
