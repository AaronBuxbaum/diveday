import type { Scene } from "../scene";
import { SHOP_SETUP_EVENT_SCENES } from "./shop-setup-events";
import { SHOP_SETUP_SETTING_SCENES } from "./shop-setup-settings";

export const SHOP_SETUP_SCENES: readonly Scene[] = [
  ...SHOP_SETUP_EVENT_SCENES,
  ...SHOP_SETUP_SETTING_SCENES,
];
