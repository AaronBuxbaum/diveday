import { describe, expect, it } from "vitest";
import { type OrderStatus, orderStatus } from "@/db/schema";
import { ORDER_STATUS_TABLE } from "./order-status";

const MATRIX: Record<OrderStatus, readonly [string, string, string, string]> = {
  open: ["divers.shared.orderStatus.open", "orders.detail.status.open", "primary", "open"],
  paid: ["divers.shared.orderStatus.paid", "orders.detail.status.paid", "success", "paid"],
  void: ["divers.shared.orderStatus.void", "orders.detail.status.void", "neutral", "paid"],
  uncollectible: [
    "divers.shared.orderStatus.uncollectible",
    "orders.detail.status.uncollectible",
    "danger",
    "refunded",
  ],
  partly_refunded: [
    "divers.shared.orderStatus.partlyRefunded",
    "orders.detail.status.partlyRefunded",
    "warning",
    "refunded",
  ],
  refunded: [
    "divers.shared.orderStatus.refunded",
    "orders.detail.status.refunded",
    "warning",
    "refunded",
  ],
};

describe("ORDER_STATUS_TABLE", () => {
  it("has a row for every order status and no other", () => {
    expect(Object.keys(ORDER_STATUS_TABLE).sort()).toEqual([...orderStatus.enumValues].sort());
  });

  it.each(orderStatus.enumValues)("%s answers the pinned labels, tone and story", (status) => {
    const row = ORDER_STATUS_TABLE[status];
    expect([row.labelKey, row.detailLabelKey, row.tone, row.storyState]).toEqual(MATRIX[status]);
  });
});
