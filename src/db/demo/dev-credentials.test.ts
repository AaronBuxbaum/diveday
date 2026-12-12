import { describe, expect, it } from "vitest";
import { DEMO_SHOP_SLUG } from "./demo-shop";
import demoShop from "./demo-shop.json";
import { DEV_STAFF_LOGINS } from "./dev-credentials";
import credentials from "./dev-credentials.json";

/**
 * The dev logins and the demo slug have one source each (`dev-credentials.json`,
 * `demo-shop.json`), so
 * a `.mjs` script that cannot import TypeScript still cannot drift from the
 * seed: a copy that fell behind signed the contact sheet in as nobody and
 * photographed the sign-in page for every route.
 */
describe("dev credentials", () => {
  it("re-exports the JSON files unchanged", () => {
    expect(DEV_STAFF_LOGINS).toEqual(credentials.staffLogins);
    expect(DEMO_SHOP_SLUG).toBe(demoShop.slug);
  });
});
