import { expect, type Locator, type Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openIfClosed } from "./dom-helpers";
import { counterPath, daysFromNow, diver, openMoreSettings, staff } from "./helpers";
import { openRosterDetails, rosterRow, unfoldGuestGroups } from "./roster-helpers";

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
  if (!(await open.evaluate((el) => el.closest("details")?.open))) await open.click();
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
  await page.getByLabel(staff("schedule.builder.whatIsIt")).fill(options.title);
  await page.getByLabel(staff("schedule.builder.date")).fill(options.date);
  await page.getByLabel(staff("schedule.builder.departs")).fill(options.departsAt);
  await page.getByLabel(staff("schedule.builder.returns")).fill(options.returnsAt);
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
    await page.getByLabel(staff("schedule.builder.seats")).fill(String(options.capacity));
  }
  if (options.price !== undefined) {
    await page.getByLabel(/Price per diver/).fill(String(options.price));
  }
  if (options.cancellationWindowHours !== undefined) {
    await page
      .getByLabel(staff("schedule.builder.cancellationWindowLabel"))
      .fill(String(options.cancellationWindowHours));
  }
  if (options.minimumBookings !== undefined) {
    await page
      .getByLabel(staff("schedule.builder.minimumBookingsLabel"))
      .fill(String(options.minimumBookings));
  }
  if (options.minimumDecisionHours !== undefined) {
    await page
      .getByLabel(staff("schedule.builder.minimumDecisionLabel"))
      .fill(String(options.minimumDecisionHours));
  }
  await page.getByRole("button", { name: staff("schedule.builder.putOnBoard") }).click();
  await expect(page.getByRole("status")).toContainText(options.title);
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

/** The trip id in the address bar of a trip page or one of its children. */
export function tripIdFromUrl(page: Page): string {
  const id = new URL(page.url()).pathname.split("/")[4];
  if (!id) throw new Error(`no trip id in ${page.url()}`);
  return id;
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
 * Open one departure **inside the embed widget**, by the visitor's route: the widget shows the next
 * four departures, so this follows its full-schedule link (a new tab), finds the trip there, closes
 * the tab and opens the trip in the frame.
 */
export async function openTripInEmbed(page: Page, title: string | RegExp): Promise<void> {
  const [fullSchedule] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("link", { name: diver("schedule.embedSeeFullSchedule") }).click(),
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
