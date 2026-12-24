import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, READ_ONLY, signedInAs, signedInAsOwner, test } from "./fixtures";

const staff = staffTranslator("en-US");

const whatsappLimitCopy = staffTranslator("en-US")("shared.limits.ownerOrManager", {
  act: "whatsapp",
});

const WHATSAPP_SETTINGS = "/shop/blue-mantis/settings/whatsapp";

/**
 * The WhatsApp settings surface (docs ADR 20260802-whatsapp-embedded-signup).
 *
 * Connecting runs through Meta's own hosted Embedded Signup popup, which needs
 * Meta to have approved DiveDay's app — so on the e2e fleet, which configures no
 * `META_*` credentials, the page is in its coming-soon state. That is exactly
 * the state every shop sees today, and it is what these tests cover: one card
 * states it, no connection action is offered, and the surface is still owner/manager work.
 *
 * The signup exchange itself is covered by unit tests against an injected fetch
 * (`src/features/messages/whatsapp-signup/rules.test.ts`); it cannot be exercised here
 * without a live Meta app, and the fleet blocks external HTTP on purpose.
 *
 * READ_ONLY holds here — and matters more than usual: `shop_whatsapp_accounts` is
 * one of the four shop-scoped tables `/api/test/reset` does *not* restore. Nothing
 * in this file can write one. The Connect button is asserted absent, there is no
 * credential field to fill, and the captain half is refusals.
 */

test.describe("WhatsApp settings", () => {
  signedInAsOwner();

  test("tells a shop the connection is coming rather than offering a dead button", {
    tag: READ_ONLY,
  }, async ({ page }) => {
    await page.goto(WHATSAPP_SETTINGS);

    await expect(
      page.getByRole("heading", { name: staff("whatsapp.status.notConnectedHeading") }),
    ).toBeVisible();
    const t = staffTranslator("en-US");
    await expect(page.getByText(t("whatsapp.status.unavailableDescription"))).toBeVisible();
    await expect(
      page.getByRole("button", { name: t("whatsapp.signup.connect"), exact: true }),
    ).toHaveCount(0);
  });

  test("says courtesy messages keep going out as SMS meanwhile", { tag: READ_ONLY }, async ({
    page,
  }) => {
    await page.goto(WHATSAPP_SETTINGS);

    await expect(page.getByText("keep going out as SMS", { exact: false })).toBeVisible();
  });

  test("states the coming-soon case once, not in three stacked boxes", { tag: READ_ONLY }, async ({
    page,
  }) => {
    await page.goto(WHATSAPP_SETTINGS);

    // The how-to renders once following it would get a shop somewhere; with no
    // Meta app approved there is one card and one state description.
    await expect(page.getByRole("heading", { name: staff("whatsapp.setup.heading") })).toHaveCount(
      0,
    );
    await expect(page.getByRole("heading", { name: "Coming soon" })).toHaveCount(0);
    // The whole point of Embedded Signup over the previous flow: no token, no
    // phone number id, nothing to copy across from Meta's tools.
    await expect(page.getByLabel("Access token")).toHaveCount(0);
    await expect(page.getByLabel("Phone number ID")).toHaveCount(0);
  });
});

test.describe("WhatsApp settings authorization", () => {
  // A captain runs the boat but does not hold the shop's credentials.
  signedInAs("captain");

  test("a captain cannot reach WhatsApp settings", { tag: READ_ONLY }, async ({ page }) => {
    await page.goto(WHATSAPP_SETTINGS);

    // Asserted on the notice rather than the URL: the settings page clears its
    // own `?notice=` param client-side once shown, so a URL assertion races that
    // cleanup. The words are what the captain actually gets either way.
    await expect(page.getByText(whatsappLimitCopy)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: staff("whatsapp.status.notConnectedHeading") }),
    ).toHaveCount(0);
  });

  test("and is not offered the link from the settings index", { tag: READ_ONLY }, async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings");

    // Scoped to `main`: the settings sub-nav carries its own "WhatsApp" tab,
    // which is not the door row this asserts about.
    await expect(
      page.getByRole("main").getByRole("link", { name: staff("whatsapp.title"), exact: true }),
    ).toHaveCount(0);
  });
});
