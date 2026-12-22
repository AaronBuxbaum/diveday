import { createHmac } from "node:crypto";
import { type APIRequestContext, expect, type Locator, type Page } from "@playwright/test";
import { DEV_STAFF_LOGINS } from "../src/db/demo/dev-credentials";
import { LOCALE_COOKIE } from "../src/i18n/locale-cookie";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { E2E_FROZEN_CLOCK, E2E_STRIPE_TEST_WEBHOOK_SECRET } from "./servers";

const courseNeedsInstructorCopy = staffTranslator("en-US")("trips.crew.courseNeedsInstructor");

// Sign-out revokes the database session the per-worker storage state caches; a changed generation
// tells the fixture to sign in again.
let staffStorageStateGeneration = 0;

/** Select one named crew member whether their option also names a day-off warning. */
export async function selectCrewByName(page: Page, name: string): Promise<void> {
  const select = page.getByLabel("Assign crew");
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
  await page.getByLabel("Email").fill(DEV_STAFF_LOGINS.owner.email);
  await page.getByLabel("Password").fill(DEV_STAFF_LOGINS.owner.password);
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
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.getByRole("button", { name: "Sign out? Confirm", exact: true }).click();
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
  const control = page.getByLabel("People", { exact: true });
  await expect(control).toHaveAttribute("data-hydrated", "true");
  if ((await control.evaluate((node: Element) => node.tagName)) === "SELECT") {
    await control.selectOption(String(count));
    return;
  }
  if ((await control.evaluate((node: Element) => node.tagName)) === "FIELDSET") {
    const field = control.locator('input[name="partySize"]');
    const current = Number(await field.inputValue());
    const button = control.getByRole("button", {
      name: count > current ? "More people" : "Fewer people",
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
  await step.getByLabel("What’s this dive for?").selectOption({ label });
  await step.getByRole("button", { name: "Save day-of details" }).click();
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

/**
 * Open a departure from the staff schedule board, which the page must already be on. Only the title
 * is a link, and the board is one week, so a later departure is reached by paging.
 */
export async function openTripFromBoard(page: Page, title: string) {
  await (await walkBoardWeeksFor(page, title)).click();
  await expect(page).toHaveURL(/\/trips\//);
}

/**
 * Move between a departure's surfaces by URL (ADR 20261117-trip-page-clock). Trip lands on the phase
 * the trip is in now, with no `?phase=` or `?view=` left from a redirect.
 */
export async function openTripTab(page: Page, tab: "Trip" | "Manifest" | "Prep") {
  // Wait for the departure before reading the address bar: a click resolves when its request leaves,
  // not when the URL commits (`check:e2e-hygiene`'s `action-race`).
  await page.waitForURL(TRIP_SURFACE_URL).catch(() => {
    throw new Error(`openTripTab called from ${page.url()}, which is not a departure`);
  });
  const url = new URL(page.url());
  const root = url.pathname.match(/^(.*\/trips\/[^/?#]+)/)?.[1];
  if (!root) throw new Error(`openTripTab called from ${url.pathname}, which is not a departure`);
  const target = tab === "Trip" ? root : `${root}/${tab.toLowerCase()}`;
  // Edit trip is `?view=edit` and a phase is `?phase=`; only the bare path is the trip as it stands.
  const onTarget =
    url.pathname === target &&
    (tab !== "Trip" || (!url.searchParams.has("view") && !url.searchParams.has("phase")));
  if (onTarget) return;
  await page.goto(target);
  await page.waitForURL(
    tab === "Trip" ? TRIP_ROOT_URL : new RegExp(`/${tab.toLowerCase()}(\\?|#|$)`),
  );
}

/**
 * **A diver's row in a departure's roster ledger**, scoped to the ledger: a diver with no fit on
 * file is also named in "Sizes still missing", and a page-wide match is a strict-mode violation.
 */
export async function openGuestFolio(page: Page, diverName: string): Promise<void> {
  // A departure with nobody booked draws its roster empty, and so invisible.
  await expect(
    page.locator("#roster").filter({ visible: true }).or(page.locator("#roster:not(:has(li))")),
  ).toHaveCount(1);
  const folios = page.locator("[data-guest-folios]").filter({ visible: true });
  if (!(await folios.count())) return;
  await unfoldGuestGroups(folios);
  const name = guestOpenButton(page, folios, diverName);
  // A caller may be asserting that a cancelled or moved person is absent.
  if ((await name.count()) === 0) return;
  if ((await name.getAttribute("aria-expanded")) !== "true") await name.click();
  await expect(name).toHaveAttribute("aria-expanded", "true");
}

/** The fix list folds everyone fine into one line; open every fold. */
async function unfoldGuestGroups(folios: Locator): Promise<void> {
  const folded = folios.locator('button[data-fix-fold][aria-expanded="false"]');
  while (await folded.count()) await folded.first().click();
}

/** The button that opens a guest in place, found by the name it labels. */
function guestOpenButton(page: Page, folios: Locator, diverName: string): Locator {
  return folios.locator("button[data-guest-open]").filter({
    has: page.locator('span[id^="guest-name-"]', {
      hasText: new RegExp(`^${escapeRegExp(diverName)}$`),
    }),
  });
}

export async function rosterRow(page: Page, diverName: string): Promise<Locator> {
  await openGuestFolio(page, diverName);
  const folios = page.locator("[data-guest-folios]").filter({ visible: true });
  const name = (await folios.count()) ? guestOpenButton(page, folios, diverName) : null;
  const bookingId =
    name && (await name.count()) ? await name.getAttribute("data-guest-open") : null;
  if (bookingId) {
    const row = page.locator(`#roster li[id="booking-${bookingId}"]`);
    return row;
  }
  return page.locator('#roster li[id^="booking-"]').filter({ hasText: diverName });
}

const TRIP_ROOT_URL = /\/trips\/[^/?#]+(?:[?#]|$)/;
/** Any of a departure's surfaces — the root itself, or one of its sub-pages. */
const TRIP_SURFACE_URL = /\/trips\/[^/?#]+/;

/** Open Edit trip (`?view=edit`) before using its rows; a caller on a phase is moved across by URL. */
export async function openTripAbout(page: Page): Promise<Locator> {
  const about = page.locator("section#about");
  // A click resolves before the URL commits: wait for the trip root before reading the address.
  await page.waitForURL(TRIP_ROOT_URL);
  await expect(page.locator("[data-trip-phases]").or(about)).toBeVisible();
  const url = new URL(page.url());
  if (url.searchParams.get("view") !== "edit" && (await about.count()) === 0) {
    url.searchParams.set("view", "edit");
    url.hash = "";
    await page.goto(url.toString());
  }
  await expect(about).toBeVisible();
  return about;
}

/** Edit trip's call-off card: the weather call and cancelling the trip. Run-wide acts are on the series page. */
export async function openTripMore(page: Page): Promise<Locator> {
  await openTripAbout(page);
  const card = page.locator("section#call-off");
  await expect(card).toBeVisible();
  // At rest the destructive doors wait behind "Call it off…".
  const open = card.locator("summary[data-call-off-open]");
  if (!(await open.evaluate((el) => (el.parentElement as HTMLDetailsElement).open)))
    await open.click();
  return card;
}

export type TripPhase = "filling" | "ready" | "checkin" | "water" | "wrapped";

/** Open one phase of the trip from its phase strip, the way staff do, and wait for its panel. */
export async function openTripPhase(page: Page, phase: TripPhase): Promise<void> {
  await page.waitForURL(TRIP_SURFACE_URL);
  await page.locator(`[data-trip-phases] a[data-phase="${phase}"]`).click();
  await expect(page.locator(`[data-trip-phases] a[data-phase="${phase}"]`)).toHaveAttribute(
    "aria-current",
    "page",
  );
}

/** Follow one of the trip header's More menu rows by its name. */
export async function openTripMenuLink(page: Page, name: string): Promise<void> {
  const t = staffTranslator("en-US");
  const menu = page
    .locator("[data-more-menu]")
    .filter({ has: page.getByRole("button", { name: t("trips.clock.more"), exact: true }) })
    .filter({ visible: true })
    .first();
  const trigger = menu.getByRole("button", { name: t("trips.clock.more"), exact: true });
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  await menu.locator("[data-more-menu-panel]").getByRole("link", { name, exact: true }).click();
}

/** Start an incident report from the trip header's More menu and wait for the new draft's page. */
export async function reportTripIncident(page: Page): Promise<void> {
  const t = staffTranslator("en-US");
  const more = { name: t("trips.clock.more"), exact: true };
  const menu = page
    .locator("[data-more-menu]")
    .filter({ has: page.getByRole("button", more) })
    .filter({ visible: true })
    .first();
  const trigger = menu.getByRole("button", more);
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  await menu
    .locator("[data-more-menu-panel]")
    .getByRole("button", { name: t("trips.clock.reportIncident"), exact: true })
    .click();
  await page.waitForURL(/\/incidents\/[0-9a-f-]+$/);
}

/**
 * Open the trip's add form: from the header's More menu while the trip has a seat, by address on a
 * full one (whose form wait-lists). Returns the form.
 */
export async function addGuestForm(page: Page): Promise<Locator> {
  const t = staffTranslator("en-US");
  const form = page.locator("#add-a-booking");
  if ((await form.count()) === 0) {
    await page.waitForURL(TRIP_ROOT_URL);
    const trigger = page
      .getByRole("button", { name: t("trips.clock.more"), exact: true })
      .filter({ visible: true })
      .first();
    await trigger.click();
    const add = page
      .locator("[data-more-menu-panel]")
      .getByRole("link", { name: t("trips.clock.addGuest"), exact: true });
    if (await add.count()) {
      await add.click();
    } else {
      await page.keyboard.press("Escape");
      const url = new URL(page.url());
      url.searchParams.set("add", "1");
      await page.goto(url.toString());
    }
    // `add=1` stays in the address, so a refresh draws the band open again.
    await expect(form).toBeVisible();
    await expect(page).toHaveURL(/[?&]add=1/);
  }
  await expect(form).toBeVisible();
  return form;
}

/** The add form's returning-diver search, the form opened first. */
export async function openAddAGuest(page: Page): Promise<Locator> {
  const t = staffTranslator("en-US");
  const find = (await addGuestForm(page)).getByRole("searchbox", {
    name: t("trips.addDiver.findLabel"),
  });
  await expect(find).toBeVisible();
  return find;
}

/**
 * Taps "Add <name> to the trip" on a Trip page opened at `?diverq=`. Waits for `FlashParams` to strip
 * `diverq`: until the body has mounted, its hydration reflow can move the button under the press.
 */
export async function addFoundGuest(page: Page, name: string): Promise<void> {
  await expect(page).not.toHaveURL(/[?&]diverq=/);
  await page.getByRole("button", { name: `Add ${name} to the trip` }).click();
}

/** Seat a returning diver from the add form's search, and wait for the page to open them in place. */
export async function addReturningGuest(page: Page, name: string): Promise<void> {
  const t = staffTranslator("en-US");
  const find = await openAddAGuest(page);
  await find.fill(name);
  await find.press("Enter");
  await Promise.all([
    page.waitForURL((url) => url.searchParams.get("notice")?.startsWith("diver-added") === true),
    page
      .locator("#add-a-booking")
      .getByRole("button", { name: t("trips.addDiver.addPersonAriaLabel", { name }) })
      .click(),
  ]);
  await expect(page.getByRole("button", { name, exact: true, expanded: true })).toBeVisible();
}

/** The new-guest form for this trip, through the add form's "Add a guest". */
export async function openNewGuestForm(page: Page): Promise<void> {
  const t = staffTranslator("en-US");
  const form = await addGuestForm(page);
  await form
    .getByRole("link", { name: t("trips.addDiver.addDiver"), exact: true })
    .first()
    .click();
  await page.waitForURL(/\/divers\?add=1/);
}

/** The series page under Schedule for the departure on screen, where the run is changed. */
export async function openSeriesPage(page: Page): Promise<void> {
  await openTripAbout(page);
  const t = staffTranslator("en-US");
  await page
    .locator("section#series")
    .getByRole("link", { name: t("trips.clock.edit.schedule"), exact: true })
    .click();
  await page.waitForURL(/\/schedule\/series\//);
}

/** Open Edit trip's closed "More settings", where its rarer rows fold. */
export async function openMoreSettings(page: Page): Promise<void> {
  const settings = page.locator("details").filter({ has: page.locator("section#more-settings") });
  if ((await settings.count()) > 0) await openIfClosed(settings);
}

/**
 * Open one About row's editor by its label. A row opens itself only while it has open work, so a
 * settled one takes a tap.
 */
export async function openTripAboutRow(page: Page, label: string): Promise<Locator> {
  await openTripAbout(page);
  const row = page.getByRole("group", { name: label, exact: true });
  // Rare rows fold into "More settings"; role queries see only what is on screen.
  if ((await row.count()) === 0) await openMoreSettings(page);
  await expect(row).toBeVisible();
  await openIfClosed(row);
  return row;
}

/**
 * Create a trip through the full-depth (`?add=full`) board form. Course selection re-renders the form
 * and boat selection sets capacity, so select each before filling affected fields. Waits for the
 * title in the notice: a first trip may redirect to the shop home.
 */
export async function createTrip(
  page: Page,
  options: {
    title: string;
    date: string;
    departsAt: string;
    returnsAt: string;
    shopSlug?: string;
    course?: string;
    capacity?: number;
    price?: number;
    cancellationWindowHours?: number;
    diveMode?: "boat" | "shore" | "pool";
    minimumBookings?: number;
    minimumDecisionHours?: number;
    /** A boat from the shop's fleet, by name (the option reads "<name> (<seats> seats)"). */
    boat?: string;
  },
): Promise<void> {
  await page.goto(`/shop/${options.shopSlug ?? "blue-mantis"}/schedule/board?add=full`);
  if (options.course !== undefined) {
    // By name, not label: board rows carry aria-labels naming their departure.
    await page.locator('select[name="courseId"]').selectOption({ label: options.course });
  }
  await page.getByLabel("What is it").fill(options.title);
  await page.getByLabel("Date").fill(options.date);
  await page.getByLabel("Departs").fill(options.departsAt);
  await page.getByLabel("Returns").fill(options.returnsAt);
  if (options.diveMode !== undefined)
    await page.locator('select[name="diveMode"]').selectOption(options.diveMode);
  if (options.boat !== undefined) {
    const select = page.locator('select[name="boatId"]');
    const value = await select
      .locator("option", { hasText: `${options.boat} (` })
      .first()
      .getAttribute("value");
    if (!value) throw new Error(`createTrip: no boat named ${options.boat}`);
    await select.selectOption(value);
  }
  if (options.capacity !== undefined) {
    await page.getByLabel("Passenger places").fill(String(options.capacity));
  }
  if (options.price !== undefined) {
    await page.getByLabel(/Price per diver/).fill(String(options.price));
  }
  if (options.cancellationWindowHours !== undefined) {
    await page.getByLabel("Free cancellation until").fill(String(options.cancellationWindowHours));
  }
  if (options.minimumBookings !== undefined) {
    await page.getByLabel("Minimum to run").fill(String(options.minimumBookings));
  }
  if (options.minimumDecisionHours !== undefined) {
    await page.getByLabel("Decide by").fill(String(options.minimumDecisionHours));
  }
  await page.getByRole("button", { name: "Put it on the board" }).click();
  await expect(page.getByRole("status")).toContainText(options.title);
}

/**
 * Send a waiver to the first diver on the Trip roster (crew and wait-list excluded) and return the
 * Sign link their request carried.
 */
export async function sendWaiverForFirstDiver(page: Page): Promise<string> {
  const row = await openFirstRosterRowWith(page, "Send waiver");
  await row.getByRole("button", { name: "Send waiver", exact: true }).click();
  return waiverRequestLinkAfterSend(page, row);
}

/** The name of the guest opened in place on the Trip page's guest list. */
export async function openedGuestName(page: Page): Promise<string> {
  const name = page
    .locator('[data-guest-folios] button[data-guest-open][aria-expanded="true"]')
    .locator('span[id^="guest-name-"]')
    .first();
  return (await name.innerText()).trim();
}

/** Open and return the first booking row that offers a currently folded control. */
export async function openFirstRosterRowWith(page: Page, control: string): Promise<Locator> {
  await expect(page.locator("#roster").filter({ visible: true })).toBeVisible();
  const folios = page.locator("[data-guest-folios]").filter({ visible: true });
  if (await folios.count()) {
    await unfoldGuestGroups(folios);
    const ids = await folios
      .locator("button[data-guest-open]")
      .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-guest-open")));
    for (const id of ids) {
      const open = folios.locator(`button[data-guest-open="${id}"]`).first();
      if ((await open.getAttribute("aria-expanded")) !== "true") await open.click();
      const candidate = page.locator(`#roster li[id="booking-${id}"]`).first();
      if (
        await candidate.locator("button", { hasText: new RegExp(`^\\s*${control}\\s*$`) }).count()
      ) {
        await openRosterDetails(candidate);
        return candidate;
      }
    }
    throw new Error(`No guest folio offers ${control}`);
  }
  const row = page
    .locator('#roster li[id^="booking-"]')
    // `page.locator`, not `getByRole`: role queries see visible elements only, and the control is folded.
    .filter({ has: page.locator("button", { hasText: new RegExp(`^\\s*${control}\\s*$`) }) })
    .first();
  // Pinned by id: the control's label changes the moment it is tapped.
  const id = await row.getAttribute("id");
  const pinned = page.locator(`#roster li[id="${id}"]`).first();
  await openRosterDetails(pinned);
  return pinned;
}

/** Open one diver's row on the Trip page, where every fix for their seat waits. */
export async function openRosterRow(page: Page, diverName: string): Promise<Locator> {
  const row = await rosterRow(page, diverName);
  await openRosterDetails(row);
  return row;
}

/**
 * **The staff home's one heading**: today's date. `\s`, not a space: a formatted date keeps month and
 * day together with U+00A0, and `toHaveText` matches a regex against the raw text.
 */
export const STAFF_DAY_HEADING = /^[A-Z][a-z]+\s\d{1,2}$/;

/** Allow the fixed eight-second hold and the send to finish (ADR 20260906-before-you-ask). */
export const HELD_SEND_TIMEOUT_MS = 20_000;

/**
 * **The link a seat's waiver request carried**, after the caller tapped "Send waiver" on `row`. E2e
 * has no email provider, so the test door reads the link the email carries. Waits out the held send:
 * the door refuses a seat nobody has sent to.
 */
export async function waiverRequestLinkAfterSend(page: Page, row: Locator): Promise<string> {
  const outcome = page
    .locator("#roster")
    .filter({ visible: true })
    .getByRole("status")
    .filter({ hasText: "send email from this deployment" });
  await expect(outcome).toBeVisible({ timeout: HELD_SEND_TIMEOUT_MS });
  const id = (await row.getAttribute("id"))?.replace(/^booking-/, "");
  if (!id) throw new Error("the waiver send's row names no booking");
  const response = await page.request.post("/api/test/shop", {
    data: { facts: [{ name: "waiverRequestLink", bookingId: id }] },
  });
  if (!response.ok()) {
    throw new Error(`waiverRequestLink returned ${response.status()}: ${await response.text()}`);
  }
  const { values } = await response.json();
  return values.waiverRequestLink.path;
}

/**
 * A clear signature lands back on the diver's checklist with the step done. `FlashParams` may already
 * have stripped `?saved=waiver`, so the checklist line is the proof.
 */
export async function expectSignedOnThread(page: Page): Promise<void> {
  await expect(page).toHaveURL(/\/ready\/[^/?]+(?:\?saved=waiver)?$/);
  await expect(
    page.getByText(diverTranslator("en-US")("ready.checklistDetail.waiver_done")),
  ).toBeVisible();
}

/** Read the link from the toast the diver-record copy button reports its outcome in. */
export async function waiverLinkFromToast(page: Page): Promise<string> {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await expect(page.getByRole("status")).toHaveText(/^(Copied|Try again)$/);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const path = copied.startsWith("http") ? new URL(copied).pathname : copied;
  if (!path.startsWith("/waivers/")) {
    throw new Error(`expected a /waivers/ bearer link on the clipboard, got ${copied}`);
  }
  return path;
}

/** Open a copied waiver link on this browser; it opens straight to its form. */
export async function openCopiedWaiverLink(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByLabel("Type your full name")).toBeVisible();
}

/** Bound the board crawl to 13 weekly hops (about a quarter year). */
const MAX_WEEK_HOPS = 13;

/**
 * Find the exact title link on the current board, following the next-week pager for at most
 * `MAX_WEEK_HOPS`. It does not wait for a just-submitted trip: await the action's notice first.
 */
async function walkBoardWeeksFor(page: Page, title: string | RegExp): Promise<Locator> {
  // count() does not auto-wait; Activity can retain a prior builder, so only the visible one counts.
  await page.locator("[data-schedule-builder]").filter({ visible: true }).waitFor();
  const board = page.locator("[data-week-board]").filter({ visible: true });
  for (let hops = 0; hops < MAX_WEEK_HOPS; hops++) {
    const link = board.getByRole("link", { name: title, exact: true });
    if ((await link.count()) > 0) return link.first();
    // Follow the explicit next-week link by href, even when it is off-screen.
    const next = board.locator('a[data-week-step="next"]');
    if ((await next.count()) === 0) break;
    const nextHref = await next.getAttribute("href");
    if (!nextHref) break;
    await page.goto(nextHref);
    await page.locator("[data-schedule-builder]").filter({ visible: true }).waitFor();
  }
  throw new Error(`trip "${title}" not found on the schedule board after paging`);
}

/** Open a shop's board and find a trip, optionally starting at a known week. */
export async function findTripOnBoard(
  page: Page,
  shopSlug: string,
  title: string | RegExp,
  options: { daysOut?: number } = {},
): Promise<Locator> {
  const week = options.daysOut === undefined ? "" : `?week=${daysFromNow(options.daysOut)}`;
  await page.goto(`/shop/${shopSlug}/schedule/board${week}`);
  return walkBoardWeeksFor(page, title);
}

/** Return the card href without clicking and racing its navigation. */
export async function tripPathByTitle(
  page: Page,
  shopSlug: string,
  title: string | RegExp,
  options: { daysOut?: number } = {},
): Promise<string> {
  const link = await findTripOnBoard(page, shopSlug, title, options);
  const href = await link.getAttribute("href");
  if (!href) throw new Error(`no trip card found for ${title}`);
  return href;
}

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

/** The new-diver form for this boat, for tests that are not about the "Add diver" link. */
export function addDiverFormPath(shopSlug: string, tripId: string): string {
  return `/shop/${shopSlug}/divers?add=1&surface=departure&tripId=${tripId}`;
}

/** Seat a returning diver from the trip's add form, landing as an ordinary "Diver added…" notice. */
export async function seatFromRoster(page: Page, tripId: string, name: string): Promise<void> {
  await page.goto(counterPath("blue-mantis", tripId));
  const find = await openAddAGuest(page);
  await find.fill(name);
  await find.press("Enter");
  await page.getByRole("button", { name: `Add ${name} to the trip` }).click();
  await page.waitForURL(new RegExp(`/trips/${tripId}\\?notice=diver-added`));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A seeded departure's trip id; `daysOut` is the seed's own offset, so the board opens on that week. */
export async function seededTripId(
  page: Page,
  shopSlug: string,
  title: string,
  options: { daysOut?: number } = {},
): Promise<string> {
  const href = await tripPathByTitle(page, shopSlug, title, options);
  const tripId = href.match(/\/trips\/([0-9a-f-]+)/i)?.[1];
  if (!tripId) throw new Error(`could not read a trip id from "${href}" for ${title}`);
  return tripId;
}

/** Get the same settings rail at any viewport width. */
export async function openSettingsRail(page: Page): Promise<Locator> {
  const rail = page.getByRole("navigation", { name: "Settings sections" });
  await expect(rail).toBeVisible();
  // A row clicked while the rail still moves its current row into view lands on its neighbour.
  await expect(rail.locator("[data-settings-rail-scroller]")).toHaveAttribute(
    "data-rail-settled",
    "",
  );
  return rail;
}

export async function openSettingsRow(page: Page, heading: string) {
  const rail = await openSettingsRail(page);
  await rail.getByRole("link", { name: heading, exact: true }).click();
  const details = page
    .locator("details")
    .filter({ has: page.getByRole("heading", { level: 3, name: heading, exact: true }) })
    .first();
  await expect(details).toBeVisible();
  await expect(details).toHaveAttribute("open", "");
}

/** The booking operations are the opened guest's More menu (`guestAction`); this opens the guest. */
export async function openBookingActions(row: Locator): Promise<void> {
  await openRosterDetails(row);
}

export async function openRosterDetails(row: Locator): Promise<void> {
  // The row's own disclosure, by its mark: the desk's "Not here" door is also a direct `<details>`.
  const disclosure = row
    .locator(":scope > details")
    .filter({ has: row.page().locator('summary[aria-label^="Details for "]') });
  if (await disclosure.count()) await openIfClosed(disclosure);
  // The opened guest's private details: a flagged medical answer, a held
  // seat's matched record.
  const privateDetails = row.locator("[data-opened-guest] details.group\\/private");
  if (await privateDetails.count()) await openIfClosed(privateDetails.first());
}

/** Open the opened guest's More menu, beside Close. Returns its panel. */
export async function openGuestMenu(row: Locator): Promise<Locator> {
  const menu = row.locator("[data-guest-more]");
  const trigger = menu.locator("button[aria-expanded]").first();
  if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
  const panel = menu.locator("[data-more-menu-panel]");
  await expect(panel).toBeVisible();
  return panel;
}

/** Where the opened guest's "Open guest profile" row goes; the menu is closed again after. */
export async function guestProfileHref(row: Locator): Promise<string | null> {
  const panel = await openGuestMenu(row);
  const href = await panel
    .getByRole("link", { name: staffTranslator("en-US")("trips.folio.openProfile"), exact: true })
    .getAttribute("href");
  await row.page().keyboard.press("Escape");
  await expect(panel).toBeHidden();
  return href;
}

/** One row of the opened guest's facts list, by its label; its word opens the form under it. */
export function guestFact(row: Locator, label: string | RegExp): Locator {
  return row.locator("details").filter({
    has: row.page().locator(":scope > summary[data-guest-fact]", { hasText: label }),
  });
}

/**
 * Choose one of the guest's More rows by name: a link follows; a row that asks a question opens its
 * sheet. On a row with no menu (a finished departure) it is the control itself.
 */
export async function guestAction(row: Locator, name: string): Promise<void> {
  if ((await row.locator("[data-guest-more]").count()) === 0) {
    await row.getByText(name, { exact: true }).first().click();
    return;
  }
  const panel = await openGuestMenu(row);
  await panel
    .locator("a, button")
    .filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) })
    .click();
}

/**
 * Open a Trip roster card's private-notes disclosure. Checked before clicking: adding a note does not
 * navigate, so the disclosure is still open when a spec comes back to delete one.
 */
export async function openRosterNotes(row: Locator): Promise<void> {
  await openRosterDetails(row);
  await openIfClosed(
    row.locator("details").filter({
      has: row.page().locator(":scope > summary", {
        hasText: /Private notes/,
      }),
    }),
  );
}

/** One person open on the Deck, by name; a no-op when they are already there. */
export async function openDeckPerson(page: Page, name: string, locale = "en-US"): Promise<void> {
  const t = staffTranslator(locale);
  const person = page.locator('[data-deck-screen="person"]').filter({ visible: true });
  if (await person.getByRole("heading", { name, exact: true }).count()) return;
  await page.getByRole("button", { name: t("manifest.deck.find"), exact: true }).click();
  const list = page.locator('[data-deck-screen="find"]');
  await list.getByRole("searchbox").fill("");
  await list.getByRole("button", { name, exact: true }).click();
  await expect(person.getByRole("heading", { name, exact: true })).toBeVisible();
}

/** **One dive's log, where it is written**: the Trip page, On the water. Opens and returns its form. */
export async function openDiveLog(page: Page, tripId: string, dive = 1): Promise<Locator> {
  const slug = new URL(page.url()).pathname.split("/")[2];
  await page.goto(`/shop/${slug}/trips/${tripId}?phase=water`);
  await page
    .locator("summary")
    .filter({ hasText: `Dive ${dive}` })
    .click();
  return page.locator("form").filter({ hasText: `Dive ${dive}` });
}

/** The trip id in the address bar of a trip page or one of its children. */
export function tripIdFromUrl(page: Page): string {
  const id = new URL(page.url()).pathname.split("/")[4];
  if (!id) throw new Error(`no trip id in ${page.url()}`);
  return id;
}

export async function openDeckDetails(page: Page, locale = "en-US"): Promise<void> {
  const t = staffTranslator(locale);
  const details = page
    .locator("[data-deck-screen]")
    .filter({ visible: true })
    .locator("details")
    .filter({
      has: page.locator(":scope > summary", {
        hasText: new RegExp(`^${escapeRegExp(t("manifest.deck.details"))}$`),
      }),
    })
    .last();
  await openIfClosed(details);
}

/** One person's receipt: the whole screen at first, then the line kept above the next person. */
export function deckReceipt(page: Page, name: string, locale = "en-US"): Locator {
  const undo = staffTranslator(locale)("manifest.deck.undo", { name });
  return page
    .locator("[data-deck-receipt]")
    .filter({ has: page.getByRole("button", { name: undo, exact: true }) });
}

/** Keeps the receipt on screen: the Deck does not move on while one of its controls has focus. */
export async function stayOnReceipt(page: Page): Promise<void> {
  const receipt = page.locator('[data-deck-screen="receipt"]');
  await receipt.locator("[data-deck-receipt] button").first().focus();
  await expect(receipt).toBeVisible();
}

/** The one person's row a Deck screen has open; guest and crew rows keep their own ids. */
export function personPanel(page: Page): Locator {
  return page
    .locator("li[id^='offline-roll-call-'], #offline-crew-roll-call > li")
    .filter({ visible: true });
}

export async function manifestRow(page: Page, name: string, locale = "en-US"): Promise<Locator> {
  const t = staffTranslator(locale);
  await openDeckPerson(page, name, locale);
  const row = personPanel(page).filter({
    has: page.getByRole("heading", { name, exact: true }),
  });
  if (!(await row.isVisible())) {
    await page.getByRole("button", { name: t("manifest.deck.exception"), exact: true }).click();
  }
  await expect(row).toBeVisible();
  return row;
}

/**
 * Wait until the manifest's offline copy has been saved in the background, read off the freshness
 * pill, which rides the summary line rather than the collapsed "On this phone" group.
 */
export async function offlineCopySaved(page: Page, locale = "en-US"): Promise<void> {
  const t = staffTranslator(locale);
  const labels = [
    t("trips.offlineManifestManager.freshnessCurrent"),
    t("trips.offlineManifestManager.freshnessAging"),
    t("trips.offlineManifestManager.freshnessStale"),
  ];
  await expect(page.locator("[data-offline-copy]")).toContainText(
    new RegExp(`(?:${labels.map(escapeRegExp).join("|")})`),
  );
}

/** Open the manifest's boat check, which rests as one line counting what is checked. */
export async function openBoatCheck(page: Page): Promise<void> {
  if (await page.locator("[data-deck-screen]").count()) await openDeckDetails(page);
  await openIfClosed(
    page
      .locator("details")
      .filter({ has: page.locator("#pre-departure-check-heading") })
      .first(),
  );
}

/** Open the manifest's "On this phone" group — offline detail, push, toggles. */
export async function openOnThisPhone(page: Page, locale = "en-US"): Promise<void> {
  await expect(page.locator("[data-deck-screen]").filter({ visible: true })).toBeVisible();
  await openDeckDetails(page, locale);
  await openIfClosed(
    page
      .locator("#offline-heading")
      .filter({ visible: true })
      .locator("xpath=ancestor::details[1]"),
  );
}

/** Open what a roll-call row keeps folded: the contact facts, and the step that records "not back aboard". */
export async function openManifestPerson(row: Locator): Promise<void> {
  await openIfClosed(row.locator("details").first());
  const exception = row.locator("details[data-roll-call-exception]");
  if (await exception.count()) await openIfClosed(exception);
}

/** Open a trip's activity log through the header's More menu; it lands on Wrapped up with the log open. */
export async function openTripActivity(page: Page): Promise<void> {
  const t = staffTranslator("en-US");
  await page.waitForURL(TRIP_SURFACE_URL);
  if (!/\/trips\/[^/?#]+(?:[?#]|$)/.test(page.url())) await openTripTab(page, "Trip");
  await openTripMenuLink(page, t("trips.clock.activity"));
  await page.waitForURL(/\?phase=wrapped#trip-activity/);
  const activity = page.locator("details#trip-activity");
  await expect(activity).toBeVisible();
  await openIfClosed(activity);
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

/**
 * Open the Gear and sizes group's "Can’t fill a size?" disclosure (H-20260724-initial-gear-policy-sizing),
 * opening the group first. Absent once a flag is up.
 */
export async function openCantFillASize(page: Page): Promise<void> {
  const gear = await openDiverFileGroup(page, "Gear and sizes");
  await openIfClosed(gear.locator("details").filter({ hasText: "Can’t fill a size?" }).first());
}

/**
 * Native `open` is DOM state React never touches, so check before toggling. `> summary`: a nested
 * disclosure's summary would be ambiguous, or the wrong one.
 */
export async function openIfClosed(details: Locator): Promise<void> {
  const isOpen = await details.evaluate((el) => (el as HTMLDetailsElement).open);
  if (!isOpen) await details.locator("> summary").click();
  await disclosureSettled(details);
}

/**
 * **Wait for a disclosure's body to finish arriving, not merely to be open**: `content-visibility`
 * transitions discretely, so for a frame after `open` flips the panel has no height. Opacity reaches
 * `1` only once the arrival has run.
 */
export async function disclosureSettled(details: Locator): Promise<void> {
  await expect
    .poll(() =>
      details.evaluate((el) => {
        const transitioning = el.getAnimations().some((animation) => {
          const effect = animation.effect;
          return (
            effect instanceof KeyframeEffect &&
            effect.pseudoElement === "::details-content" &&
            animation.playState !== "finished" &&
            animation.playState !== "idle"
          );
        });
        return getComputedStyle(el, "::details-content").opacity === "1" && !transitioning;
      }),
    )
    .toBe(true);
}

/**
 * Open one departure **inside the embed widget**, by the visitor's route: the widget shows the next
 * four departures, so this follows its full-schedule link (a new tab), finds the trip there, closes
 * the tab and opens the trip in the frame.
 */
export async function openTripInEmbed(page: Page, title: string | RegExp): Promise<void> {
  const [fullSchedule] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("link", { name: "See the full schedule" }).click(),
  ]);
  await fullSchedule
    .locator("li, a")
    .filter({ hasText: title })
    .filter({ visible: true })
    .first()
    .click();
  // A client navigation: reading `url()` before it settles hands back the schedule.
  await fullSchedule.waitForURL(/\/trips\//);
  // The full page's trip path, read as the framed trip page's twin.
  const tripPath = new URL(fullSchedule.url()).pathname.replace(
    /^(\/s\/[^/]+)\/trips\//,
    "$1/embed/trip/",
  );
  await fullSchedule.close();
  await page.goto(tripPath, { waitUntil: "domcontentloaded" });
}

/** Open the "Mark signed on paper" form inside `scope` once React owns the trigger; a click before hydration is swallowed. */
export async function openPaperWaiverForm(scope: Page | Locator) {
  const trigger = scope.getByRole("button", { name: "Mark signed on paper" });
  await expect(trigger).toHaveAttribute("data-hydrated", "true");
  await trigger.click();
}

/** Write a course form on the waivers page and wait for its save. The door is a native `<details>`. */
export async function writeCourseForm(page: Page, title: string, body: string): Promise<void> {
  await page.goto("/shop/blue-mantis/settings/waivers#course-form-new");
  // Toggling while the fragment's client reveal is still arriving can close the destination.
  const definitions = page.locator("#course-forms").filter({ visible: true });
  const newForm = page.locator("#course-form-new").filter({ visible: true });
  await expect(definitions).toHaveAttribute("open", "");
  await expect(newForm).toHaveAttribute("open", "");
  await disclosureSettled(definitions);
  await disclosureSettled(newForm);
  await page.locator("#course-form-title-new").fill(title);
  await page.locator("#course-form-body-new").fill(body);
  await page.getByRole("button", { name: "Add form" }).click();
  // The exact title: `hasText` substring-matched a seeded form before the save landed.
  await expect(
    page.locator("#course-forms summary").getByText(title, { exact: true }),
  ).toBeVisible();
}

/** Choose a written course form on a course's page and wait for the save. */
export async function requireCourseForm(
  page: Page,
  courseSlug: string,
  title: string,
): Promise<void> {
  await page.goto(`/shop/blue-mantis/courses/${courseSlug}/edit`);
  // A closed row of the course page's one form.
  const forms = page.locator("#forms");
  await forms.locator("> summary").click();
  await forms.getByRole("checkbox", { name: title, exact: true }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Course page saved")).toBeVisible();
}

/**
 * Schedule a session of Open Water Diver with an instructor on its crew, so
 * it takes bookings, and return the staff path of its Trip page.
 */
export async function scheduleCrewedOpenWaterSession(
  page: Page,
  title: string,
  daysOut: number,
): Promise<string> {
  await createTrip(page, {
    course: "Open Water Diver",
    title,
    date: daysFromNow(daysOut),
    departsAt: "08:00",
    returnsAt: "17:00",
  });
  const tripPath = await tripPathByTitle(page, "blue-mantis", new RegExp(`^${title}$`));
  await page.goto(tripPath);
  await openTripAbout(page);
  // The refusal line is server-rendered, so the Details tab has painted; the picker is controlled, so a
  // pick before hydration no-ops.
  await expect(page.getByText(courseNeedsInstructorCopy)).toBeVisible();
  await expect(page.getByLabel("Assign crew")).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Assign crew").selectOption({ label: "Marcus Webb" });
  await expect(page.getByRole("button", { name: "Unassign Marcus Webb" })).toBeVisible();
  return tripPath;
}

/**
 * Book the last-listed Open Water session as a signed-out visitor and return the prep link's path:
 * sessions list soonest first, and a spec schedules past every seeded one.
 */
export async function bookOpenWaterSession(
  page: Page,
  name: string,
  email: string,
): Promise<string> {
  await page.goto("/s/blue-mantis/courses/open-water-diver");
  await page.getByRole("link", { name: "Enroll on this date" }).last().click();
  await expect(page.getByLabel("People", { exact: true })).toHaveAttribute("data-hydrated", "true");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await acceptAgeAttestation(page);
  await page
    .locator("form", { has: page.getByLabel("People", { exact: true }) })
    .getByRole("button", { name: /^(Book|Enroll)/ })
    .click();
  await expect(page).toHaveURL(/\/ready\//);
  return new URL(page.url()).pathname;
}
