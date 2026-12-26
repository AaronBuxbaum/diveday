import { expect, it, vi } from "vitest";
import { HOUR_MS } from "./clock";
import { SHOP_TICK_INTERVAL_MS } from "./cron-schedule";

vi.mock("../../../config/crons.json", () => ({
  default: { crons: { "shop-tick": "0 */2 * * *" } },
}));

it("takes the shop tick's interval from the deployed schedule", () => {
  expect(SHOP_TICK_INTERVAL_MS).toBe(2 * HOUR_MS);
});
