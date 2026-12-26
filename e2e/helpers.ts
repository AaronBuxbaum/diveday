import { createHmac } from "node:crypto";
import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import { DEV_STAFF_LOGINS } from "../src/db/demo/dev-credentials";
import { PAGE_SIZE } from "../src/db/platform/paging";
import { LOCALE_COOKIE } from "../src/i18n/locale-cookie";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { escapeRegExp, openIfClosed } from "./dom-helpers";
import { E2E_FROZEN_CLOCK, E2E_STRIPE_TEST_WEBHOOK_SECRET } from "./servers";

export const diver = diverTranslator("en-US");
export const staff = staffTranslator("en-US");

// Sign-out revokes the database session the per-worker storage state caches; a changed generation
// tells the fixture to sign in again.
let staffStorageStateGeneration = 0;

/** Select one named crew member whether their option also names a day-off warning. */
export async function selectCrewByName(page: Page, name: string): Promise<void> {
  const select = page.getByLabel(staff("trips.crew.assignLabel"));
  const labels = await select.locator("option").allTextContents();
  const matching = labels
    .map((label) => label.trim())
    .filter((label) => label === name || label.startsWith(`${name} — `));
  expect(matching, `one crew option for ${name}`).toHaveLength(1);
  const [label] = matching;
  if (!label) throw new Error(`Missing crew option for ${name}`);
  await select.selectOption({ label });
}

export function currentStaffStorageStateGeneration(): number {
  return staffStorageStateGeneration;
}

function invalidateStaffStorageState(): void {
  staffStorageStateGeneration += 1;
}

/** Sign in through the dev credential form as the seeded owner. */
export async function signInAsOwner(page: Page) {
  await page.goto("/sign-in");
  await page.getByLabel(diver("account.common.email")).fill(DEV_STAFF_LOGINS.owner.email);
  await page.getByLabel(diver("account.common.password")).fill(DEV_STAFF_LOGINS.owner.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/shop/);
}

/**
 * Sign out through the header's identity menu. Sign out is a two-tap InlineConfirm: the first tap
 * only arms it. `[data-identity-menu]` is the stable hook; the trigger's name is the shop's own.
 */
export async function signOut(page: Page) {
  const identityMenu = page.locator("[data-identity-menu]");
  await expect(identityMenu).toHaveAttribute("data-hydrated", "true");
  await identityMenu.click();
  await page.getByRole("button", { name: staff("shared.shopNav.signOut"), exact: true }).click();
  await page
    .getByRole("button", { name: staff("shared.shopNav.signOutConfirm"), exact: true })
    .click();
  await expect(page).toHaveURL(/\/$/);
  invalidateStaffStorageState();
}

/** Check a course booking's required minimum-age attestation when present. */
export async function acceptAgeAttestation(page: Page) {
  const checkbox = page.getByRole("checkbox", { name: /confirm every diver on this booking/ });
  if (await checkbox.isVisible().catch(() => false)) {
    await checkbox.check();
  }
}

/**
 * Set party size after hydration. Booking uses a bounded stepper; waitlists
 * keep their existing radio/select control.
 */
export async function choosePartySize(page: Page, count: number) {
  const control = page.getByLabel(diver("party.numberOfDivers"), { exact: true });
  await expect(control).toHaveAttribute("data-hydrated", "true");
  if ((await control.evaluate((node: Element) => node.tagName)) === "SELECT") {
    await control.selectOption(String(count));
    return;
  }
  if ((await control.evaluate((node: Element) => node.tagName)) === "FIELDSET") {
    const field = control.locator('input[name="partySize"]');
    const current = Number(await field.inputValue());
    const button = control.getByRole("button", {
      name: count > current ? diver("party.morePeople") : diver("party.fewerPeople"),
      exact: true,
    });
    for (let step = 0; step < Math.abs(count - current); step += 1) await button.click();
    await expect(field).toHaveValue(String(count));
    return;
  }
  const label = count === 1 ? "1 person" : `${count} people`;
  // Radio inputs are visually hidden: click the wrapping label by value, then assert the radio's name.
  await control.locator(`label:has(input[value="${count}"])`).click();
  await expect(page.getByRole("radio", { name: label, exact: true })).toBeChecked();
}

/** Save the diver's Day-of dive intent and wait for the action's status. */
export async function saveDiveIntent(page: Page, label: string) {
  const step = await openThreadStep(page, "dayof");
  await step.getByLabel(diver("ready.intentHeading")).selectOption({ label });
  await step.getByRole("button", { name: diver("ready.dayOfSave") }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Saved. The crew will see your answers" }),
  ).toBeVisible();
}

/** Follow the schedule's pages to a named departure. */
export async function findNamedScheduleTrip(
  page: Page,
  title: string,
  locale: "en-US" | "es-ES" = "en-US",
) {
  const t = diverTranslator(locale);
  const list = page.getByRole("list", { name: t("schedule.tripListLabel") });
  await expect(list).toBeVisible();
  const trip = list.getByRole("link", { name: title }).first();
  while ((await trip.count()) === 0) {
    const later = page.getByRole("link", { name: t("schedule.showLater") });
    await expect(later).toBeVisible();
    const previousUrl = page.url();
    await later.click();
    await page.waitForURL((url) => url.href !== previousUrl);
    await expect(list).toBeVisible();
  }
  return trip;
}

/** Open a named departure through the schedule. */
export async function openNamedScheduleTrip(
  page: Page,
  title: string,
  locale: "en-US" | "es-ES" = "en-US",
) {
  await (await findNamedScheduleTrip(page, title, locale)).click();
}

/** Open a future departure with available seats from the schedule. */
export async function openFirstBookableScheduleTrip(page: Page) {
  const list = page.getByRole("list", { name: diverTranslator("en-US")("schedule.tripListLabel") });
  const trip = list.getByRole("link", { name: /(?:[0-9]+ seats?|last seat)/i }).first();
  await expect(trip).toBeVisible();
  await trip.click();
}

/** Submit one booking on the open public trip and wait for its `/ready/<token>` thread. */
export async function bookASeatAndOpenThread(page: Page, name: string, email?: string) {
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page
    .getByLabel("Email", { exact: true })
    .fill(
      email ?? `${name.toLowerCase().replace(/[^a-z]+/g, "-")}-${e2eNow().getTime()}@example.com`,
    );
  await acceptAgeAttestation(page);
  await page
    .locator("form", { has: page.getByLabel("People", { exact: true }) })
    .getByRole("button", { name: /^(Book|Enroll)/ })
    .click();
  await expect(page).toHaveURL(/\/ready\//);
}

/** The visible trip-prep status, excluding hidden streamed or preserved copies. */
export function threadStatus(page: Page): Locator {
  return page.locator('[data-testid="thread-status"]').filter({ visible: true });
}

/** Open and return the visible direct details for one trip-prep step, excluding nested card disclosures and a hidden Activity copy. */
export async function openThreadStep(page: Page, step: string): Promise<Locator> {
  const details = page.locator(`[data-thread-step="${step}"] > details`).filter({ visible: true });
  await details.waitFor();
  // A tap before React owns the step can be undone when the thread hydrates.
  await expect(details).toHaveAttribute("data-hydrated", "true");
  if (await details.evaluate((element: HTMLDetailsElement) => element.open)) return details;
  await details.locator(":scope > summary").click();
  // The open attribute confirms the disclosure transition; its body can lay out later.
  await expect(details).toHaveAttribute("open", "");
  return details;
}

/** Open one visible recap door; these independent disclosures may stay open together. */
export async function openRecapDoor(page: Page, door: string): Promise<Locator> {
  const details = page.locator(`[data-recap-door="${door}"] details`).filter({ visible: true });
  await details.waitFor();
  if (await details.evaluate((element: HTMLDetailsElement) => element.open)) return details;
  await details.locator("summary").click();
  await expect(details).toHaveAttribute("open", "");
  return details;
}

/** "Now" as the server sees it: the fleet freezes its clock at E2E_FROZEN_CLOCK, so dates are relative to that. */
export function e2eNow(): Date {
  return new Date(E2E_FROZEN_CLOCK);
}

/**
 * **Pay a Stripe invoice the way Stripe does**: a signed test-mode `invoice.paid` posted to the real
 * webhook, the only door that marks an invoice paid. Signed at the frozen clock the server checks.
 */
export async function payInvoiceThroughWebhook(
  request: APIRequestContext,
  invoice: { invoiceId: string; stripeAccountId: string; amountCents: number },
): Promise<void> {
  await postSignedStripeEvent(request, {
    id: `evt_e2e_${invoice.invoiceId}`,
    type: "invoice.paid",
    account: invoice.stripeAccountId,
    data: { object: { id: invoice.invoiceId, amount_paid: invoice.amountCents } },
  });
}

/**
 * **Settle a card payment at booking the way Stripe does**: a signed `checkout.session.completed`
 * with `payment_status: "paid"`, the one event that clears a booking's payment gate.
 */
export async function payCheckoutThroughWebhook(
  request: APIRequestContext,
  checkout: { sessionId: string; stripeAccountId: string; amountCents: number },
): Promise<void> {
  await postSignedStripeEvent(request, {
    id: `evt_e2e_${checkout.sessionId}`,
    type: "checkout.session.completed",
    account: checkout.stripeAccountId,
    data: {
      object: {
        id: checkout.sessionId,
        object: "checkout.session",
        payment_status: "paid",
        status: "complete",
        amount_total: checkout.amountCents,
      },
    },
  });
}

async function postSignedStripeEvent(
  request: APIRequestContext,
  event: { id: string; type: string; account: string; data: { object: Record<string, unknown> } },
): Promise<void> {
  const created = Math.floor(e2eNow().getTime() / 1000);
  const payload = JSON.stringify({ ...event, created, livemode: false });
  const signature = createHmac("sha256", E2E_STRIPE_TEST_WEBHOOK_SECRET)
    .update(`${created}.${payload}`)
    .digest("hex");
  const response = await request.post("/api/webhooks/stripe", {
    data: payload,
    headers: {
      "content-type": "application/json",
      "stripe-signature": `t=${created},v1=${signature}`,
    },
  });
  expect(response.status()).toBe(200);
}

/** The diver's booking page for a trip reached as staff: both namespaces share the trip id. */
export function publicTripUrl(staffTripUrl: string): string {
  return staffTripUrl.replace("/shop/", "/s/");
}

/** An ISO date (YYYY-MM-DD) `days` from the frozen clock, for date inputs. */
export function daysFromNow(days: number): string {
  return new Date(e2eNow().getTime() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Sign in through the dev credential form as any seeded staff login. */
export async function signInAs(page: Page, login: { email: string; password: string }) {
  await page.goto("/sign-in");
  // Reader choice overrides browser preferences.
  const reader = (await page.context().cookies(page.url())).find(
    (cookie) => cookie.name === LOCALE_COOKIE,
  );
  const words = diverTranslator(reader?.value ?? (await page.locator("html").getAttribute("lang")));
  await page.getByLabel(words("account.common.email"), { exact: true }).fill(login.email);
  await page.getByLabel(words("account.common.password"), { exact: true }).fill(login.password);
  await page.getByRole("button", { name: words("account.signIn.submit"), exact: true }).click();
  await expect(page).toHaveURL(/\/shop/);
}

/** Open Edit trip's closed "More settings", where its rarer rows fold. */
export async function openMoreSettings(page: Page): Promise<void> {
  const settings = page.locator("details").filter({ has: page.locator("section#more-settings") });
  if ((await settings.count()) > 0) await openIfClosed(settings);
}

/**
 * **The staff home's one heading**: today's date. `\s`, not a space: a formatted date keeps month and
 * day together with U+00A0, and `toHaveText` matches a regex against the raw text.
 */
export const STAFF_DAY_HEADING = /^[A-Z][a-z]+\s\d{1,2}$/;

/**
 * Open the counter for a diver's boat the way the desk does: Today's arrival lookup, then the match's
 * row, landing on the departure's Trip page. Returns the trip id.
 */
export async function openCounterFor(page: Page, shopSlug: string, diverName: string) {
  await page.goto(`/shop/${shopSlug}?q=${encodeURIComponent(diverName)}`);
  await page
    .getByRole("link", { name: new RegExp(`check-in for ${escapeRegExp(diverName)}$`) })
    .first()
    .click();
  await page.waitForURL(new RegExp(`/shop/${shopSlug}/trips/[0-9a-f-]{36}(\\?[^#]*)?(#.*)?$`));
  // A departure lights Schedule; a sidebar left on Today is a stale router.
  await page
    .locator("a[aria-current]")
    .filter({ hasText: "Schedule", visible: true })
    .first()
    .waitFor();
  // The header can hydrate before this departure's client roster.
  await page.locator("[data-guest-folios]").waitFor({ state: "visible" });
  const tripId = new URL(page.url()).pathname.match(/\/trips\/([0-9a-f-]{36})$/)?.[1];
  if (!tripId) throw new Error(`no trip id in ${page.url()} after opening ${diverName}'s counter`);
  return tripId;
}

/** The counter for one boat: the departure's Trip page, the trip root. */
export function counterPath(shopSlug: string, tripId: string): string {
  return `/shop/${shopSlug}/trips/${tripId}`;
}

/** Get the same settings rail at any viewport width. */
export async function openSettingsRail(page: Page): Promise<Locator> {
  const rail = page.getByRole("navigation", { name: staff("settings.main.rail.ariaLabel") });
  await expect(rail).toBeVisible();
  // A row clicked while the rail still moves lands on its neighbour.
  await expect(rail.locator("[data-settings-rail-scroller][data-rail-settled]")).toHaveCount(1);
  return rail;
}

export async function openSettingsRow(page: Page, heading: string) {
  const rail = await openSettingsRail(page);
  const row = rail.getByRole("link", { name: heading, exact: true });
  if (!(await row.count()))
    await rail.getByRole("button", { name: staff("settings.main.everythingElse") }).click();
  await row.click();
  const details = page
    .locator("details")
    .filter({ has: page.getByRole("heading", { level: 3, name: heading, exact: true }) })
    .first();
  await expect(details).toBeVisible();
  await expect(details).toHaveAttribute("open", "");
}

/**
 * Open one file group on a diver's record. Each is a closed `<details>` that opens itself only for
 * open work; one already open is left alone.
 */
export async function openDiverFileGroup(page: Page, label: string): Promise<Locator> {
  const group = page.getByRole("region", { name: label, exact: true });
  const details = group.locator("details").first();
  await expect(details).toBeVisible();
  await openIfClosed(details);
  return details;
}

export async function fillDiverActivityPage(page: Page): Promise<void> {
  for (let copy = 0; copy < PAGE_SIZE.section; copy += 1) {
    expect((await page.request.get(`${page.url()}/export`)).ok()).toBe(true);
  }
  await page.reload();
}

/**
 * Open the Gear and sizes group's "Can’t fill a size?" disclosure (H-20260724-initial-gear-policy-sizing),
 * opening the group first. Absent once a flag is up.
 */
export async function openCantFillASize(page: Page): Promise<void> {
  const gear = await openDiverFileGroup(page, "Gear and sizes");
  await openIfClosed(
    gear
      .locator("details")
      .filter({ hasText: staff("divers.rentalFit.cantFillHeading") })
      .first(),
  );
}
