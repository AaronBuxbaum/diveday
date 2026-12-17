import { findElements } from "@/test/jsx-inspect";
import { type OrderLedgerDay, OrdersLedger } from "./_components/OrdersLedger";

export const SHOP_SLUG = "blue-mantis";

/** The day groups the page handed the ledger. */
export function ledgerDays(element: unknown): OrderLedgerDay[] {
  return findElements<{ days: OrderLedgerDay[] }>(element, OrdersLedger)[0]?.props.days ?? [];
}
