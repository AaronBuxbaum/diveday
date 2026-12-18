import type { ToneName } from "@/components/ui/tone";
import type { OrderStatus } from "@/db/schema";
import type { StaffMessageKey } from "@/i18n/staff-messages";

type OrderStatusRow = {
  labelKey: StaffMessageKey;
  detailLabelKey: StaffMessageKey;
  tone: ToneName;
  storyState: "open" | "paid" | "refunded";
};

export const ORDER_STATUS_TABLE = {
  open: {
    labelKey: "divers.shared.orderStatus.open",
    detailLabelKey: "orders.detail.status.open",
    tone: "primary",
    storyState: "open",
  },
  paid: {
    labelKey: "divers.shared.orderStatus.paid",
    detailLabelKey: "orders.detail.status.paid",
    tone: "success",
    storyState: "paid",
  },
  void: {
    labelKey: "divers.shared.orderStatus.void",
    detailLabelKey: "orders.detail.status.void",
    tone: "neutral",
    storyState: "paid",
  },
  uncollectible: {
    labelKey: "divers.shared.orderStatus.uncollectible",
    detailLabelKey: "orders.detail.status.uncollectible",
    tone: "danger",
    storyState: "refunded",
  },
  partly_refunded: {
    labelKey: "divers.shared.orderStatus.partlyRefunded",
    detailLabelKey: "orders.detail.status.partlyRefunded",
    tone: "warning",
    storyState: "refunded",
  },
  refunded: {
    labelKey: "divers.shared.orderStatus.refunded",
    detailLabelKey: "orders.detail.status.refunded",
    tone: "warning",
    storyState: "refunded",
  },
} as const satisfies Record<OrderStatus, OrderStatusRow>;
