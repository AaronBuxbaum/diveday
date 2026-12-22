import { AddPanel } from "@/components/AddPanel";
import { addPanelCloseHref } from "@/lib/platform/add-panel";
import { shopPath } from "@/lib/platform/staff-notices";
import { NewOrderPanel, type PanelProps } from "./NewOrderPanel";

/** The panel's own URL key, which closing it drops; `personId` is the index's filter too. */
const NEW_ORDER_KEYS = ["bookingId"] as const;

/** The new-order form in the add panel's shell; closed, it reads nothing. */
export function OrdersAddPanel({ open, ...props }: PanelProps & { open: boolean }) {
  return (
    <AddPanel
      open={open}
      title={props.t("orders.new.title")}
      closeHref={addPanelCloseHref(
        shopPath(props.shopSlug, "orders"),
        props.search,
        NEW_ORDER_KEYS,
      )}
      closeLabel={props.t("shared.addPanel.close")}
    >
      <NewOrderPanel {...props} />
    </AddPanel>
  );
}
