import type { APIRequestContext, Page } from "@playwright/test";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { instance } from "../src/test/narrow";
import { factValue } from "./fact-values";
import { expect, signedInAsOwner, test } from "./fixtures";
import { openDiverFileGroup } from "./helpers";
import { seedFacts } from "./shop-facts";
import { tripPathByTitle } from "./trip-page-helpers";
import { HELD_SEND_TIMEOUT_MS } from "./waiver-helpers";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

/** The reef morning asks for Open Water and no specialty card; the night charter asks for a Night card nobody on the list holds. */
const REEF = "Two-Tank Reef — Molasses & French";

/** The Today row that says people want in on the reef morning's open seats. */
const WANT_IN_ROW = /3 seats open, \d+ want in/;

/** Joins the list through the public form's own write, so staff-side tests spend no budget typing a sign-up. */
async function joinTheList(
  request: APIRequestContext,
  joiner: { fullName: string; email: string; certificationLevel?: string },
): Promise<void> {
  // No upper bound, and "around from" 2020 covers today's frozen-clock departure.
  await seedFacts(request, [
    { name: "lastMinuteInterest", availableFrom: "2020-01-01", ...joiner },
  ]);
}

/** The reef morning's "Who wants in" panel, opened by the trip's own address. */
async function openWhoWantsIn(page: Page): Promise<void> {
  const tripPath = await tripPathByTitle(page, "blue-mantis", REEF);
  await page.goto(`${tripPath}?phase=filling#who-wants-in`);
  await expect(page.locator("#who-wants-in")).toBeVisible();
  // A tick before React owns the panel is lost when it hydrates, so wait for the
  // send forms to hydrate; `offerFor` waits on the row it acts on.
  await expect(page.locator('form[id^="offer-seat-"]').first()).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  // The panel keeps the names past its preview cap behind "Show N more".
  const more = page.getByText(/^Show \d+ more$/);
  if ((await more.count()) > 0) await more.first().click();
}

/** One joiner's "Offer a seat", once React owns its form, with the list's discount turned on. */
async function offerFor(page: Page, name: string) {
  const send = page.getByRole("button", {
    name: staff("trips.whoWantsIn.offerSeatAria", { name }),
  });
  await expect(send.locator("xpath=ancestor::form")).toHaveAttribute("data-hydrated", "true");
  // The discount sits in the batch the page's primary opens while somebody
  // can be offered at once, above the list otherwise.
  const discount = page.getByText(staff("trips.whoWantsIn.addDiscount"), { exact: true });
  if (!(await discount.isVisible())) await page.locator("[data-filling-primary]").click();
  await discount.click();
  return send;
}

/** The e2e fleet has no real STRIPE_SECRET_KEY, so the staff half stops where Stripe would mint the coupon. */
test("a diver joins the last-minute list from the shop's schedule page", async ({ page }) => {
  await page.goto("/s/blue-mantis");
  // Scoped: the page's second form also asks for a name and email, and
  // getByLabel matches by substring.
  const waitList = page.locator("#last-minute-list");
  await waitList.locator("summary").click();
  await waitList.getByLabel("Name").fill("Nora Quinn");
  await waitList.getByLabel("Email").fill("nora.e2e@example.com");
  // The panel lists only who fits the reef morning's Open Water ask.
  await waitList.getByLabel(diver("common.certification.level")).selectOption("open_water");
  await expect(waitList.getByLabel("I’m certified for nitrox (enriched air)")).toHaveCount(0);
  await page.locator('input[name="availableFrom"]').filter({ visible: true }).fill("2020-01-01");
  await page.getByRole("button", { name: diver("lastMinute.submit") }).click();
  await expect(
    page.getByRole("heading", { name: diver("lastMinute.joinedHeading") }),
  ).toBeVisible();
});

// The `interestUnsubscribe` fact mints a real capability token: the send flow
// never reaches a live email in e2e, and the token is hashed at rest.
test("a diver can self-serve unsubscribe from last-minute deal emails", async ({
  page,
  request,
}) => {
  await joinTheList(request, { fullName: "Uma Torres", email: "uma.e2e@example.com" });
  const values = await seedFacts(request, [
    { name: "interestUnsubscribe", email: "uma.e2e@example.com" },
  ]);
  const { token } = factValue(values, "interestUnsubscribe");

  await page.goto(`/unsubscribe/${token}`);
  await expect(
    page.getByRole("heading", { name: diver("lastMinute.unsubscribe.title") }),
  ).toBeVisible();
  await expect(
    page.getByText(diver("notifications.whatsappTemplate.exampleShopName")),
  ).toBeVisible();
  await page.getByRole("button", { name: diver("lastMinute.unsubscribe.submit") }).click();
  await expect(
    page.getByRole("heading", { name: diver("lastMinute.unsubscribe.confirmedTitle") }),
  ).toBeVisible();

  // Revisiting the same link is idempotent, not a dead link.
  await page.goto(`/unsubscribe/${token}`);
  await expect(
    page.getByRole("heading", { name: diver("lastMinute.unsubscribe.confirmedTitle") }),
  ).toBeVisible();
});

test("an unknown unsubscribe link reads as unavailable, not a crash", async ({ page }) => {
  await page.goto("/unsubscribe/not-a-real-token");
  await expect(page.getByRole("heading", { name: diver("common.deadLinkHeading") })).toBeVisible();
});

test.describe("staff and the list", () => {
  signedInAsOwner();

  test("Today nudges staff toward the departure people want in on", async ({ page, request }) => {
    await joinTheList(request, {
      fullName: "Nora Quinn",
      email: "nora.e2e@example.com",
      certificationLevel: "open_water",
    });
    await page.goto("/shop/blue-mantis");
    const nudge = page
      .locator("li")
      .filter({ hasText: WANT_IN_ROW })
      // The row itself, not the departure `<li>` it nests in: `hasText` matches an
      // ancestor as readily as the element that holds the words.
      .filter({ hasNot: page.locator("li") })
      .filter({ visible: true });
    // The panel is the tests below; following the door here would render the trip page twice.
    await expect(
      nudge.getByRole("link", { name: staff("trips.whoWantsIn.offerSeat") }),
    ).toHaveAttribute(
      "href",
      /\/shop\/blue-mantis\/trips\/[0-9a-f-]+\?phase=filling#who-wants-in$/,
    );
  });

  test("Offer seats names the first in line, holds one send, and is spent once it leaves", async ({
    page,
    request,
  }) => {
    // The hold's eight seconds, twice over: one undone, one let go.
    test.setTimeout(60_000);
    await joinTheList(request, {
      fullName: "Nora Quinn",
      email: "nora.e2e@example.com",
      certificationLevel: "open_water",
    });
    await openWhoWantsIn(page);
    const primary = page.locator("[data-filling-primary]");
    await expect(primary).toHaveCount(1);
    await expect(primary).toHaveText(/^Offer (a seat|seats)$/);
    const panel = page.locator("[data-offer-seats-panel] [data-bulk-offer]");
    await expect(panel).toBeHidden();
    await primary.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator("p").first()).toHaveText(/^Email an offer to .+\.$/);
    const send = panel.getByRole("button", { name: /^Send (the offer|\d offers)$/ });
    await expect(send.locator("xpath=ancestor::form")).toHaveAttribute("data-hydrated", "true");
    await send.click();
    await panel.getByRole("button", { name: staff("shared.sendHold.undo") }).click();
    await expect(send).toBeEnabled();
    await send.click();
    await expect(panel.locator("[data-bulk-offer-result]")).toHaveText(/^\d of \d sent\./, {
      timeout: HELD_SEND_TIMEOUT_MS,
    });
    await expect(send).toBeHidden();
  });

  test("a send that fails at Stripe is recorded on the trip, not lost", async ({
    page,
    request,
  }) => {
    // The held send takes eight seconds (ADR 20260906-before-you-ask) plus the Stripe
    // attempt; measured ~18s locally, about twice the rest on CI.
    test.setTimeout(45_000);
    // Unlocks the "not_connected" gate without ever calling real Stripe.
    await seedFacts(request, ["stripeAccount"]);
    await joinTheList(request, {
      fullName: "Nora Quinn",
      email: "nora.e2e@example.com",
      certificationLevel: "open_water",
    });
    await openWhoWantsIn(page);
    const send = await offerFor(page, "Nora Quinn");
    await send.click();
    const stripeFailed = page.getByText(staff("trips.notices.lastMinuteStripeFailed"));
    try {
      await expect(stripeFailed).toBeVisible({ timeout: HELD_SEND_TIMEOUT_MS });
    } catch (error) {
      // Fails on CI only, out of screenshot reach: log where the page ended up and
      // what it said.
      const seen = await page.evaluate(() => ({
        url: location.pathname + location.search + location.hash,
        notices: [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .map((node) => node.textContent?.trim())
          .filter(Boolean),
        promoteOpen: document.querySelector("#last-minute-deal")?.closest("details")?.open ?? null,
      }));
      throw new Error(`${instance(error, Error).message}\nPage state: ${JSON.stringify(seen)}`);
    }

    // Not exact: the failed badge prepends a decorative aria-hidden glyph.
    await expect(page.getByText(/25% off/)).toBeVisible();
    await expect(page.getByText(/failed/i)).toBeVisible();
  });

  test("a failed send attempt does not silence the Today row — nothing actually went out", async ({
    page,
    request,
  }) => {
    // The held send takes eight seconds (ADR 20260906-before-you-ask) plus the trip
    // page and Today; measured ~20s locally, about twice the rest on CI.
    test.setTimeout(45_000);
    await seedFacts(request, ["stripeAccount"]);
    await joinTheList(request, {
      fullName: "Priya Shah",
      email: "priya.e2e@example.com",
      certificationLevel: "open_water",
    });
    await openWhoWantsIn(page);
    // No real Stripe key, so this send fails at Stripe: no code went out, so the
    // Today row keeps prompting staff.
    const send = await offerFor(page, "Priya Shah");
    // ADR 20260729-shop-promo-codes: a fixed amount is named once per booking.
    await page.getByRole("combobox", { name: "Discount type" }).selectOption("amount");
    await page.getByRole("spinbutton", { name: "Discount" }).fill("20");
    await send.click();
    await expect(
      page.getByText(`${staff("trips.lastMinute.amountOff", { amount: "$20" })} ·`),
    ).toBeVisible({ timeout: HELD_SEND_TIMEOUT_MS });

    await page.goto("/shop/blue-mantis");
    await expect(page.getByText(WANT_IN_ROW)).toBeVisible();
  });

  /**
   * Nothing filters the blast by design, so the safeguard is that the declared
   * level is legible to staff before they press send.
   */
  test("a joiner's declared level reaches the staffer before they send a deal", async ({
    page,
    request,
  }) => {
    await joinTheList(request, {
      fullName: "Tess Alvarez",
      email: "tess.e2e@example.com",
      certificationLevel: "open_water",
    });
    await openWhoWantsIn(page);

    // The innermost row: the wait list's own `li` holds a list of its people.
    const recipient = page
      .locator("li:not(:has(li))")
      .filter({ hasText: "Tess Alvarez" })
      .filter({ visible: true });
    await expect(recipient).toContainText(
      staff("shared.certificationSummary.selfDeclared", { value: "Open Water" }),
    );

    // Informing, never gating: a filter would stop the offer reaching everyone the
    // shop has never carded, which is most of a deal list.
    await expect(
      page.getByRole("button", {
        name: staff("trips.whoWantsIn.offerSeatAria", { name: "Tess Alvarez" }),
      }),
    ).toBeEnabled();
  });

  /**
   * "No card at all" must not read like a certified regular who skipped the
   * question: such a joiner is absent from a cert-gated send list.
   */
  test("an uncertified joiner is excluded from the last-minute send list", async ({
    page,
    request,
  }) => {
    await joinTheList(request, {
      fullName: "Nell Byrne",
      email: "nell.e2e@example.com",
      certificationLevel: "none_declared",
    });
    await joinTheList(request, {
      fullName: "Owen Achebe",
      email: "owen.e2e@example.com",
      certificationLevel: "open_water",
    });
    await openWhoWantsIn(page);

    const recipients = page.locator("#who-wants-in");
    const row = (name: string) => recipients.locator("li:not(:has(li))").filter({ hasText: name });
    await expect(row("Owen Achebe")).toBeVisible();
    await expect(row("Nell Byrne")).toHaveCount(0);
    await expect(page.getByText(/below this departure’s requirement/)).toHaveCount(0);

    await expect(
      page.getByRole("button", {
        name: staff("trips.whoWantsIn.offerSeatAria", { name: "Owen Achebe" }),
      }),
    ).toBeEnabled();
  });

  /**
   * A self-declared card has no one-tap certify: the staffer enters agency, number
   * and level from the evidence. The diver claimed Rescue; the evidence says Open Water.
   */
  test("a self-declared card cannot be certified without verified evidence", async ({
    page,
    request,
  }) => {
    await joinTheList(request, {
      fullName: "Milo Vance",
      email: "milo.e2e@example.com",
      certificationLevel: "rescue",
    });
    // Search: the roster is paged, and a fresh joiner is not on page 1.
    await page.goto("/shop/blue-mantis/divers?q=Milo+Vance");
    await page.getByRole("link", { name: "Milo Vance" }).click();
    await openDiverFileGroup(page, "Certification records");
    const card = page.locator("li").filter({ hasText: "Rescue" }).filter({ visible: true }).first();
    await expect(card).toContainText(staff("divers.certifications.selfDeclaredLabel"));
    await expect(
      card.getByRole("button", { name: staff("divers.certifications.markCertified") }),
    ).toBeHidden();

    await card.getByText(staff("divers.certifications.sightCard")).click();
    await expect(card.getByLabel(staff("divers.certifications.sightCardLevel"))).toHaveValue(
      "rescue",
    );
    await card.getByLabel(staff("divers.certifications.sightCardLevel")).selectOption("open_water");
    await card.getByLabel(staff("divers.certifications.cardNumber")).fill("RES-8080");
    await card.getByRole("button", { name: staff("divers.certifications.markCertified") }).click();

    const certified = page.locator("li").filter({ hasText: "RES-8080" }).filter({ visible: true });
    // The attribution is the fact worth pinning: a person looked at the plastic.
    // A pattern, so reviewer name and date stay the seed's business.
    await expect(certified).toContainText(/Certified by .+ on /);
    await expect(certified).toContainText("Open Water");
    await expect(certified).not.toContainText("Rescue");
    await expect(certified).not.toContainText(staff("divers.certifications.selfDeclaredLabel"));
  });
});

/**
 * The hint panel hangs off the 20px mark, not its 44px tap target. `place()`
 * may flip it above or below; both are accepted because the gap check holds
 * either way. Do not add viewport pinning or `scrollIntoView` to force a
 * branch: scroll clamping and hover's own scroll made that flaky.
 */
test("the certification hint opens beside the mark, not beside its tap target", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis");
  const dealList = page.locator("#last-minute-list");
  await dealList.locator("summary").click();
  // By accessible name: a `<summary>` and a disclosure trigger wear the same attributes.
  const trigger = dealList.getByRole("button", {
    name: diver("common.certification.levelInfoLabel"),
  });
  await trigger.waitFor();
  // Read the id before the hover: the panel is dismissed by any scroll, and a
  // later locator action may scroll to reach its target.
  const panelId = await trigger.getAttribute("aria-controls");
  await trigger.hover();

  const geometry = await page.evaluate((id) => {
    const note = document.getElementById(id);
    const button = document.querySelector(`button[aria-controls="${id}"]`);
    const glyph = button?.querySelector("svg");
    if (!note || !button || !glyph) throw new Error("no hint on the page");
    const mark = glyph.getBoundingClientRect();
    const panel = note.getBoundingClientRect();
    const below = panel.top >= mark.bottom;
    return {
      open: getComputedStyle(note).visibility,
      below,
      markGap: below ? panel.top - mark.bottom : mark.top - panel.bottom,
      dx: panel.left - mark.left,
      markWidth: mark.width,
      // The target is a stretched `::after`, which a bounding rect cannot see.
      buttonWidth: button.getBoundingClientRect().width,
      targetWidth: Number.parseFloat(getComputedStyle(button, "::after").width),
    };
  }, panelId ?? "");

  expect(geometry.open).toBe("visible");
  expect(geometry.markWidth).toBeLessThan(24);
  expect(Math.abs(geometry.buttonWidth - geometry.markWidth)).toBeLessThanOrEqual(1);
  expect(geometry.targetWidth).toBeGreaterThanOrEqual(44);
  // `PANEL_GAP` is 8, less sub-pixel slack; off the 44px target it would be 12px further.
  expect(geometry.markGap).toBeGreaterThanOrEqual(6);
  expect(geometry.markGap).toBeLessThanOrEqual(12);
  expect(Math.abs(geometry.dx)).toBeLessThanOrEqual(2);
});
