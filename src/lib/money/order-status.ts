import type { ToneName } from "@/components/ui/tone";
import type { OrderStatus } from "@/db/schema";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { keysOf } from "@/lib/platform/typed-record";

type OrderStatusRow = {
  labelKey: StaffMessageKey;
  detailLabelKey: StaffMessageKey;
  tone: ToneName;
  storyState: "open" | "paid" | "refunded";
  holdsMoney: boolean;
};

export const ORDER_STATUS_TABLE = {
  open: {
    labelKey: "divers.shared.orderStatus.open",
    detailLabelKey: "orders.detail.status.open",
    tone: "primary",
    storyState: "open",
    holdsMoney: false,
  },
  paid: {
    labelKey: "divers.shared.orderStatus.paid",
    detailLabelKey: "orders.detail.status.paid",
    tone: "success",
    storyState: "paid",
    holdsMoney: true,
  },
  void: {
    labelKey: "divers.shared.orderStatus.void",
    detailLabelKey: "orders.detail.status.void",
    tone: "neutral",
    storyState: "paid",
    holdsMoney: false,
  },
  uncollectible: {
    labelKey: "divers.shared.orderStatus.uncollectible",
    detailLabelKey: "orders.detail.status.uncollectible",
    tone: "danger",
    storyState: "refunded",
    holdsMoney: false,
  },
  partly_refunded: {
    labelKey: "divers.shared.orderStatus.partlyRefunded",
    detailLabelKey: "orders.detail.status.partlyRefunded",
    tone: "warning",
    storyState: "refunded",
    holdsMoney: true,
  },
  refunded: {
    labelKey: "divers.shared.orderStatus.refunded",
    detailLabelKey: "orders.detail.status.refunded",
    tone: "warning",
    storyState: "refunded",
    holdsMoney: false,
  },
} as const satisfies Record<OrderStatus, OrderStatusRow>;

export function orderHoldsMoney(status: OrderStatus): boolean {
  return ORDER_STATUS_TABLE[status].holdsMoney;
}

export const orderStatusesHoldingMoney = keysOf(ORDER_STATUS_TABLE).filter(orderHoldsMoney);
