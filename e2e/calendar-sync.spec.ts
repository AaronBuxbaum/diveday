import type { Locator, Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, signedInAs, signedInAsOwner, test } from "./fixtures";
import { E2E_APP_HOST } from "./servers";

const staff = staffTranslator("en-US");

const CALENDAR_SETTINGS = "/shop/blue-mantis/me/calendar";
const calendarSettingsFor = (shopSlug: string) => `/shop/${shopSlug}/me/calendar`;
const MY_DEPARTURES = "My departures";

/**
 * A subscription is per-person shop state, and a calendar feed capability is
 * one of the rows `resetDemoSchedule` deliberately leaves standing — it clears a feed
 * only when it purges the person who owns it, so the four permanent staff keep
 * theirs across the reset by design. Every test here that mints, rotates or
 * turns off a link therefore takes a shop of its own (`privateShop`, ADR
 * 20260815-per-test-private-shops) and signs in as that shop's owner.
 *
 * Before that, whatever state the last of them reached was what the rest of the
 * worker read — and two `e2e/visual-*.spec.ts` captures wait on "Create
 * subscription link", i.e. assume the owner has no live subscription at all.
 *
 * Locators are still scoped to one panel by its heading: an owner sees two
 * ("My departures" and "All shop departures"), so a bare `.first()` on a
 * control silently answers from the wrong one.
 */
function panelFor(page: Page, heading: string): Locator {
  return page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: heading, exact: true }) })
    .filter({ visible: true });
}

/** The fetchable URL of the just-minted link: the second of the panel's two,
 * webcal first. It names the fleet's advertised address, which nothing serves. */
function mintedUrl(panel: Locator): Locator {
  return panel.locator("p.font-mono").nth(1);
}

/**
 * Mints a link and returns the path of its fetchable URL. A shop of the test's own starts
 * with nothing subscribed, so the first call takes the "Create subscription
 * link" path and a second call in the same test takes "Replace link" — which
 * is the state the rotation test is actually about.
 *
 * The panel has to be on screen before the branch is chosen. `count()` is a
 * snapshot, and on CI it answered 0 while the segment was still streaming in
 * behind its `loading.tsx` shell — which sent a never-subscribed shop down the
 * "Replace link" path, waiting on a button that shop can never show. Waiting
 * for whichever door the panel renders is what makes the choice deterministic.
 */
async function mintLink(panel: Locator): Promise<string> {
  const create = panel.getByRole("button", { name: staff("calendar.actions.create") });
  const replace = panel.getByRole("button", { name: staff("calendar.actions.rotate") });
  await expect(create.or(replace)).toBeVisible();
  if (await create.isVisible()) {
    await create.click();
  } else {
    await replace.click();
    await panel
      .getByRole("button", { name: staff("calendar.actions.confirmRotateButton") })
      .click();
  }
  await expect(
    panel.getByRole("heading", { name: staff("calendar.newLink.heading") }),
  ).toBeVisible();
  const url = (await mintedUrl(panel).innerText()).trim();
  expect(url.startsWith(`${E2E_APP_HOST}/`)).toBe(true);
  return new URL(url).pathname;
}

test.describe("staff calendar subscriptions", () => {
  signedInAsOwner();

  test("the door is in Account settings, not on the Settings hub, and says nothing about what is behind it", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/settings");
    // The feed is about the reader, not the shop (issue #2813), so Settings has
    // no row for it, and the hub explains neither of its sentences.
    const main = page.getByRole("main");
    await expect(main.getByRole("link", { name: /Calendar subscription/ })).toHaveCount(0);
    for (const caption of [
      "Put your departures on the calendar app you already use",
      "Subscribing is read-only: DiveDay never reads or changes anything in your calendar.",
    ]) {
      await expect(main.getByText(caption)).toHaveCount(0);
    }

    // The door: the identity menu's one "Account settings" row, ungated, and
    // the account page's own links (visual review 2026-10-24, A42).
    await page.locator("header [data-identity-menu]").click();
    await page.getByRole("banner").getByRole("link", { name: "Account settings" }).click();
    await page
      .getByRole("navigation", { name: "Account settings" })
      .getByRole("link", { name: staff("shared.shopNavLinks.calendarFeed"), exact: true })
      .click();
    await expect(
      page.getByRole("heading", { level: 1, name: staff("calendar.title") }),
    ).toBeVisible();
  });

  test("an unknown feed token is a plain 404, never an existence oracle", async ({ request }) => {
    for (const path of [
      "/calendar/not-a-real-token.ics",
      "/calendar/not-a-real-token",
      `/calendar/${"a".repeat(43)}.ics`,
    ]) {
      expect((await request.get(path, { headers: { cookie: "" } })).status()).toBe(404);
    }
  });
});

/**
 * The half that writes a calendar feed capability — each on a shop of its own, so
 * the subscription it leaves behind belongs to a shop nothing else reads. No
 * `signedInAsOwner()`: the fixture signs in as the minted shop's own owner.
 */
test.describe("staff calendar subscriptions, on a shop of the test's own", () => {
  test("an owner mints a feed and the URL serves their departures with no session", async ({
    page,
    request,
    privateShop,
  }) => {
    // The mint and the live sign-in the fixture pays for come out of this
    // test's own budget.
    test.setTimeout(60_000);
    await page.goto(calendarSettingsFor(privateShop.slug));
    await expect(
      page.getByRole("heading", { level: 1, name: staff("calendar.title") }),
    ).toBeVisible();

    const panel = panelFor(page, MY_DEPARTURES);
    // A shop of the test's own has never subscribed, so there is no link on
    // screen to leak — and no normalisation step to perform first.
    await expect(
      panel.getByRole("button", { name: staff("calendar.actions.create") }),
    ).toBeVisible();

    const url = await mintLink(panel);
    expect(url).toContain("/calendar/");
    expect(url).toMatch(/\.ics$/);

    // The URL *is* the capability: no cookie, still served.
    const feed = await request.get(url, { headers: { cookie: "" } });
    expect(feed.status()).toBe(200);
    expect(feed.headers()["content-type"]).toContain("text/calendar");
    expect(feed.headers()["cache-control"]).toContain("no-store");
    expect(feed.headers()["x-robots-tag"]).toContain("noindex");

    const body = await feed.text();
    expect(body).toContain("BEGIN:VCALENDAR");
    expect(body).toContain("X-WR-CALNAME:");
    expect(body.trimEnd()).toMatch(/END:VCALENDAR$/);
  });

  test("rotating a link kills the old URL immediately", async ({ page, request, privateShop }) => {
    test.setTimeout(60_000);
    await page.goto(calendarSettingsFor(privateShop.slug));
    const panel = panelFor(page, MY_DEPARTURES);

    const firstUrl = await mintLink(panel);
    expect((await request.get(firstUrl, { headers: { cookie: "" } })).status()).toBe(200);

    // Re-render so the panel offers "Replace link" from server state, which is
    // the path a returning staff member actually takes.
    await page.reload();
    const secondUrl = await mintLink(panelFor(page, MY_DEPARTURES));

    expect(secondUrl).not.toBe(firstUrl);
    expect((await request.get(firstUrl, { headers: { cookie: "" } })).status()).toBe(404);
    expect((await request.get(secondUrl, { headers: { cookie: "" } })).status()).toBe(200);
  });

  test("turning a subscription off stops the feed", async ({ page, request, privateShop }) => {
    test.setTimeout(60_000);
    await page.goto(calendarSettingsFor(privateShop.slug));
    const panel = panelFor(page, MY_DEPARTURES);

    const url = await mintLink(panel);
    expect((await request.get(url, { headers: { cookie: "" } })).status()).toBe(200);

    await panel.getByRole("button", { name: staff("calendar.actions.turnOff") }).click();
    await panel
      .getByRole("button", { name: staff("calendar.actions.confirmTurnOffButton") })
      .click();
    await expect(
      panel.getByRole("button", { name: staff("calendar.actions.create") }),
    ).toBeVisible();

    expect((await request.get(url, { headers: { cookie: "" } })).status()).toBe(404);
  });
});

test.describe("staff calendar subscriptions, as captain", () => {
  signedInAs("captain");

  test("a captain gets their own departures but not the whole shop's", async ({ page }) => {
    await page.goto(CALENDAR_SETTINGS);

    await expect(
      page.getByRole("heading", { level: 1, name: staff("calendar.title") }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: MY_DEPARTURES, exact: true })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: staff("calendar.scope.shopTrips.name") }),
    ).toHaveCount(0);
  });
});
