import { findElements } from "@/test/jsx-inspect";
import { type OrderLedgerDay, OrdersLedger } from "./_components/OrdersLedger";

export const SHOP_SLUG = "blue-mantis";

/**
 * The day groups the page handed the ledger. The rows live in a prop rather
 * than in `children`, so the tree walkers cannot see them — and reading the
 * view model is the more exact question anyway: "what did this page decide to
 * put on a row?".
 */
export function ledgerDays(element: unknown): OrderLedgerDay[] {
  return findElements<{ days: OrderLedgerDay[] }>(element, OrdersLedger)[0]?.props.days ?? [];
}
