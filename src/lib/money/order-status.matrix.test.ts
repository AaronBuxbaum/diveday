import { describe, expect, it } from "vitest";
import { type OrderStatus, orderStatus } from "@/db/schema";
import { ORDER_STATUS_TABLE, orderHoldsMoney, orderStatusesHoldingMoney } from "./order-status";

const MATRIX: Record<OrderStatus, readonly [string, string, string, string, boolean]> = {
  open: ["divers.shared.orderStatus.open", "orders.detail.status.open", "primary", "open", false],
  paid: ["divers.shared.orderStatus.paid", "orders.detail.status.paid", "success", "paid", true],
  void: ["divers.shared.orderStatus.void", "orders.detail.status.void", "neutral", "paid", false],
  uncollectible: [
    "divers.shared.orderStatus.uncollectible",
    "orders.detail.status.uncollectible",
    "danger",
    "refunded",
    false,
  ],
  partly_refunded: [
    "divers.shared.orderStatus.partlyRefunded",
    "orders.detail.status.partlyRefunded",
    "warning",
    "refunded",
    true,
  ],
  refunded: [
    "divers.shared.orderStatus.refunded",
    "orders.detail.status.refunded",
    "warning",
    "refunded",
    false,
  ],
};

describe("ORDER_STATUS_TABLE", () => {
  it("has a row for every order status and no other", () => {
    expect(Object.keys(ORDER_STATUS_TABLE).sort()).toEqual([...orderStatus.enumValues].sort());
  });

  it.each(orderStatus.enumValues)(
    "%s answers the pinned labels, tone, story and money",
    (status) => {
      const row = ORDER_STATUS_TABLE[status];
      expect([row.labelKey, row.detailLabelKey, row.tone, row.storyState, row.holdsMoney]).toEqual(
        MATRIX[status],
      );
      expect(orderHoldsMoney(status)).toBe(MATRIX[status][4]);
    },
  );

  it("lists the statuses an order holds money in", () => {
    expect(orderStatusesHoldingMoney).toEqual(["paid", "partly_refunded"]);
  });
});
