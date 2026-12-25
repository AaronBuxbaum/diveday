import type { Scene } from "../scene";
import { MONEY_CHECKOUT_SCENES } from "./money-checkouts";
import { MONEY_LEDGER_SCENES } from "./money-ledgers";
import { MONEY_ORDER_SCENES } from "./money-orders";
import { MONEY_PACKAGE_SCENES } from "./money-packages";
import { MONEY_PROMO_SCENES } from "./money-promos";

export const MONEY_SCENES: readonly Scene[] = [
  ...MONEY_ORDER_SCENES,
  ...MONEY_PACKAGE_SCENES,
  ...MONEY_PROMO_SCENES,
  ...MONEY_CHECKOUT_SCENES,
  ...MONEY_LEDGER_SCENES,
];
