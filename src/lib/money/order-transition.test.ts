import { describe, expect, it } from "vitest";
import type { OrderStatus } from "@/db/schema";
import { orderTransitionAllowed } from "./order-transition";

const STATUSES: OrderStatus[] = [
  "open",
  "paid",
  "void",
  "uncollectible",
  "partly_refunded",
  "refunded",
];

describe("orderTransitionAllowed", () => {
  it("lets every status repeat itself through every door", () => {
    for (const status of STATUSES) {
      expect(orderTransitionAllowed(status, status, "invoice")).toBe(true);
      expect(orderTransitionAllowed(status, status, "counter")).toBe(true);
    }
  });

  it("never moves money that left back to plain paid, or an ended order back to open", () => {
    expect(orderTransitionAllowed("partly_refunded", "paid", "invoice")).toBe(false);
    expect(orderTransitionAllowed("refunded", "partly_refunded", "invoice")).toBe(false);
    expect(orderTransitionAllowed("void", "open", "counter")).toBe(false);
    expect(orderTransitionAllowed("void", "paid", "invoice")).toBe(false);
    expect(orderTransitionAllowed("paid", "open", "counter")).toBe(false);
  });

  it("walks an invoice forward the way Stripe does", () => {
    expect(orderTransitionAllowed("open", "paid", "invoice")).toBe(true);
    expect(orderTransitionAllowed("open", "void", "invoice")).toBe(true);
    expect(orderTransitionAllowed("open", "uncollectible", "invoice")).toBe(true);
    expect(orderTransitionAllowed("uncollectible", "paid", "invoice")).toBe(true);
    expect(orderTransitionAllowed("uncollectible", "void", "invoice")).toBe(true);
    expect(orderTransitionAllowed("paid", "partly_refunded", "invoice")).toBe(true);
    expect(orderTransitionAllowed("paid", "refunded", "invoice")).toBe(true);
    expect(orderTransitionAllowed("partly_refunded", "refunded", "invoice")).toBe(true);
  });

  it("voids paid money only at the counter, never on a replayed invoice event", () => {
    expect(orderTransitionAllowed("paid", "void", "counter")).toBe(true);
    expect(orderTransitionAllowed("paid", "void", "invoice")).toBe(false);
    expect(orderTransitionAllowed("partly_refunded", "void", "counter")).toBe(false);
  });

  it("puts failed refund money back only on an order that gave money back", () => {
    expect(orderTransitionAllowed("refunded", "paid", "refund_failed")).toBe(true);
    expect(orderTransitionAllowed("refunded", "partly_refunded", "refund_failed")).toBe(true);
    expect(orderTransitionAllowed("partly_refunded", "paid", "refund_failed")).toBe(true);
    expect(orderTransitionAllowed("partly_refunded", "partly_refunded", "refund_failed")).toBe(
      true,
    );
    expect(orderTransitionAllowed("paid", "paid", "refund_failed")).toBe(false);
    expect(orderTransitionAllowed("void", "paid", "refund_failed")).toBe(false);
    expect(orderTransitionAllowed("refunded", "refunded", "refund_failed")).toBe(false);
    expect(orderTransitionAllowed("open", "paid", "refund_failed")).toBe(false);
  });
});
