import { DEMO_SHOP_BRAND } from "../src/db/seed/shop-brand";
import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { openDeckDetails } from "./deck-helpers";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import { daysFromNow, e2eNow } from "./helpers";
import { guestAction, openBookingActions, openGuestFolio, rosterRow } from "./roster-helpers";
import {
  createTrip,
  findTripOnBoard,
  openNewGuestForm,
  openTripAbout,
  openTripAboutRow,
  openTripMore,
  seededTripId,
} from "./trip-page-helpers";

const diverCopy = diverTranslator("en-US");

const bookingRemovedCopy = staffTranslator("en-US")("trips.notices.bookingRemoved");
const bookingRestoreCancelledCopy = staffTranslator("en-US")(
  "trips.notices.bookingRestoreCancelled",
);

const staffCopy = staffTranslator("en-US");

test("the public schedule lists seeded trips with capacity states, a month rail, and per-dive briefings", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis");
  // Schedule leads with date choices; the shop's authored identity follows the board.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(diverCopy("schedule.title"));
  await expect(
    page.getByRole("heading", { level: 2, name: diverTranslator("en-US")("schedule.aboutShop") }),
  ).toBeVisible();
  // Scoped to the row heading: the reviews shelf below quotes trip titles too.
  await expect(
    page.getByRole("heading", { level: 3, name: "Two-Tank Reef — Molasses & French" }),
  ).toBeVisible();
  // A count, not visibility: a capacity badge can double-render for a sub-frame during hydration, and
  // strict mode throws without retrying. Scoped to the list: the "Next departure" card repeats one.
  const tripList = page.getByRole("list", { name: diverCopy("schedule.tripListLabel") });
  await expect(tripList.getByText("3 seats", { exact: true })).toHaveCount(1); // 11 of 14 booked, two of them not diving
  // The sold-out wreck trip, and the weekly Saturday run sold out on its next date.
  await expect(
    tripList.getByText(diverTranslator("en-US")("fallback.full"), { exact: true }),
  ).toHaveCount(2);
  await expect(page.getByRole("link", { name: "Full trip form" })).toHaveCount(0);
  await expect(page.getByLabel("Schedule overview")).toHaveCount(0);
  // The hero says only what the shop wrote.
  await expect(page.getByText(/reserve your seat/i)).toHaveCount(0);
  await expect(page.getByText(DEMO_SHOP_BRAND.tagline)).toBeVisible();

  // A labeled region, not a `<nav>` landmark: the embed promises no navigation landmarks.
  const monthNav = page.getByRole("region", { name: diverCopy("schedule.monthNav") });
  await expect(monthNav).toBeVisible();
  // The rail opens on the first upcoming departure's month, read from the frozen clock, not the real one.
  const currentYear = e2eNow().getUTCFullYear();
  await expect(monthNav.getByText(new RegExp(`\\b${currentYear}\\b`))).toBeVisible();
  // The seed schedules departures into next month, so the rail offers it.
  await expect(monthNav.getByRole("link", { name: diverCopy("schedule.nextMonth") })).toBeVisible();

  // The card names every site the departure visits, not just dive one's.
  const twoSiteCard = tripList
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Molasses & French" });
  await expect(twoSiteCard.getByText(/^Molasses Reef and French Reef$/)).toHaveCount(1);
  // A second tank with no site yet says so in the same line.
  const openTankCard = tripList
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Benwood & Elbow" });
  await expect(openTankCard.getByText(/^Benwood Wreck · \+ 1 more dive site$/)).toHaveCount(1);

  // A multi-dive trip's public page presents every dive briefing.
  await page
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Molasses & French" })
    .getByRole("link", { name: "Two-Tank Reef — Molasses & French" })
    .click();
  // The run of dives in plan order (ADR 20260827-the-divers-thread). The second tank's site is read in
  // its own dive row: "French Reef" is also over that site's notes behind the pitch's door.
  await expect(
    page.getByRole("heading", { name: diverCopy("fallback.siteBriefing.theDay") }),
  ).toBeVisible();
  await expect(
    page.getByText(diverCopy("fallback.siteBriefing.diveNumber"), { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Dive 2", { exact: true })).toBeVisible();
  await expect(
    page
      .getByRole("listitem")
      .filter({ hasText: "Dive 2" })
      .getByText("French Reef", { exact: true }),
  ).toBeVisible();
});

/**
 * One briefing per planned dive and one site per dive that has one, so the tank without a site has
 * to say so on its own card.
 */
test("a tank with no site yet says so on the booking page, so one site and two dives read as a plan", async ({
  page,
}) => {
  await page.goto("/s/blue-mantis");
  await page
    .getByRole("list", { name: diverCopy("schedule.tripListLabel") })
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Benwood & Elbow" })
    .getByRole("link", { name: "Two-Tank Reef — Benwood & Elbow" })
    .click();
  await expect(
    page.getByRole("heading", { name: diverCopy("fallback.siteBriefing.theDay") }),
  ).toBeVisible();
  // Read off the dive list: the log-entry preview under it names the day's sites too.
  const dives = page
    .locator("section")
    .filter({ has: page.getByRole("heading", { name: diverCopy("fallback.siteBriefing.theDay") }) })
    .getByRole("list")
    .first();
  await expect(dives.getByText("Benwood Wreck", { exact: true })).toBeVisible();
  await expect(page.getByText(diverCopy("trip.siteToBeConfirmed"))).toHaveCount(1);
});

/** The per-trip crew role picker (ADR 20260803-per-trip-crew-role). */
test.describe("per-trip crew role", () => {
  signedInAsOwner();

  test("staff set the job a crew member is doing on one sailing, and it survives a reload", async ({
    page,
  }) => {
    // Create, page to it, assign, three role writes and two reloads: each a full round trip.
    test.setTimeout(60_000);
    // Its own departure, so a crew edit never moves a seeded charter's crew count under a parallel spec.
    const title = `Crew role charter ${e2eNow().getTime()}`;
    await createTrip(page, {
      title,
      date: daysFromNow(21),
      departsAt: "08:00",
      returnsAt: "12:00",
    });
    // Read the card's href: reading `page.url()` after a click races the streamed board.
    const link = await findTripOnBoard(page, "blue-mantis", title);
    const href = await link.getAttribute("href");
    if (!href) throw new Error(`no trip card found for ${title}`);
    await page.goto(href);

    // The crew row opens itself while the boat has nobody on it, so every visit after the first assign
    // takes a tap.
    await openTripAboutRow(page, "Crew");
    await expect(page.getByLabel(staffCopy("trips.crew.assignLabel"))).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    await page
      .getByLabel(staffCopy("trips.crew.assignLabel"))
      .selectOption({ label: "Keiko Tanaka" });
    await expect(page.getByRole("button", { name: "Unassign Keiko Tanaka" })).toBeVisible();

    const picker = page.getByLabel("Job Keiko Tanaka is doing on this trip");
    await picker.selectOption("captain");
    await expect(picker).toHaveValue("captain");

    // It is a write, not a client-side toggle: the ratio reads this column.
    await page.reload();
    await openTripAboutRow(page, "Crew");
    await expect(page.getByLabel("Job Keiko Tanaka is doing on this trip")).toHaveValue("captain");

    // "Not specified" is reachable again: it is the honest default, and clearing it must never need SQL.
    await page.getByLabel("Job Keiko Tanaka is doing on this trip").selectOption("");
    // The select re-renders only once the server accepted the write, so this waits for persistence before
    // the reload.
    await expect(page.getByLabel("Job Keiko Tanaka is doing on this trip")).toHaveValue("");
    await page.reload();
    await openTripAboutRow(page, "Crew");
    await expect(page.getByLabel("Job Keiko Tanaka is doing on this trip")).toHaveValue("");
  });
});

/**
 * A trip's page opens with how the boat stands, said once, then the guest list as a fix list (ADR
 * 20261117-trip-page-clock). The seeded reef trip's one blocked diver leads it, opened in place.
 */
test.describe("trip pulse", () => {
  signedInAsOwner();

  test("the Trip surface answers how the boat stands, and the blocked guest leads the list", async ({
    page,
  }) => {
    const link = await findTripOnBoard(page, "blue-mantis", "Two-Tank Reef — Molasses & French");
    const href = await link.getAttribute("href");
    if (!href) throw new Error("no trip card found for the seeded reef trip");
    await page.goto(href);

    await expect(
      page.getByText(
        new RegExp(
          `^${staffCopy("trips.clock.sentence.cantBoard", { count: 1 }).replace(".", "\\.")}`,
        ),
      ),
    ).toBeVisible();
    await expect(page.getByText(/^\d+ of \d+ here\b/)).toBeVisible();
    // The named guest opens the actual requirements that keep this seat blocked.
    await expect(
      page
        .locator('[data-fix-group="cantBoard"]')
        .getByRole("button", { name: "Priya Sharma", exact: true }),
    ).toBeVisible();
    const row = await rosterRow(page, "Priya Sharma");
    await expect(
      row.getByRole("region", { name: staffCopy("trips.folio.beforeBoarding"), exact: true }),
    ).toBeVisible();
  });

  test("the money fact's link opens an Orders index narrowed to that one departure", async ({
    page,
  }) => {
    const tripId = await seededTripId(page, "blue-mantis", "Two-Tank Reef — Molasses & French");
    const filteredByTrip = staffCopy("orders.index.filteredByTrip", {
      title: "Two-Tank Reef — Molasses & French",
    });

    // A row's presence is the barrier: the ledger and filter line stream in together, and `count()` never
    // waits.
    await page.goto("/shop/blue-mantis/orders?status=open&range=all");
    const rows = page.locator('ul[aria-labelledby^="orders-day-"] > li');
    await expect(rows.first()).toBeVisible();
    const shopWide = await rows.count();
    expect(shopWide).toBeGreaterThan(1);

    // The seed puts one open invoice on this departure; Orders narrows to it by `tripId`.
    await page.goto(`/shop/blue-mantis/orders?status=open&range=all&tripId=${tripId}`);
    // Narrowed, saying so with the departure's own name.
    await expect(page.getByText(filteredByTrip, { exact: true })).toBeVisible();
    expect(await rows.count()).toBeLessThan(shopWide);
    // The way back to the departure, and the way back out of the filter.
    await expect(
      page.getByRole("link", { name: staffCopy("orders.index.openFilteredTrip") }),
    ).toHaveAttribute("href", `/shop/blue-mantis/trips/${tripId}`);
    await expect(page.getByRole("link", { name: "Clear filters" }).first()).toBeVisible();

    // Another filter keeps the departure as a hidden rider. The toolbar applies on change, so wait for its
    // handler first.
    await page.locator('#orders-search[data-hydrated="true"]').waitFor();
    await page.getByLabel(staffCopy("orders.index.filters.rangeLabel")).selectOption("recent");
    await expect(page).toHaveURL(new RegExp(`tripId=${tripId}`));
    await expect(page.getByText(filteredByTrip, { exact: true })).toBeVisible();
  });
});

test.describe("trip print packet", () => {
  signedInAsOwner();

  test("the Trip surface opens a complete printable trip packet", async ({ page }) => {
    const tripId = await seededTripId(page, "blue-mantis", "Two-Tank Reef — Molasses & French");
    await page.goto(`/shop/blue-mantis/trips/${tripId}`);
    await openTripAbout(page);
    await expect(
      page.getByRole("button", { name: staffCopy("trips.about.printPacket") }),
    ).toBeVisible();

    const popupPromise = page.waitForEvent("popup");
    await page.getByRole("button", { name: staffCopy("trips.about.printPacket") }).click();
    const popup = await popupPromise;
    await popup.waitForLoadState("domcontentloaded");
    await expect(popup).toHaveURL(new RegExp(`/shop/blue-mantis/trips/${tripId}\\?print=1$`));
    await expect(
      popup.getByRole("heading", { name: staffCopy("manifest.medicalAlertsPrintedTitle") }),
    ).toBeVisible();
    await popup.emulateMedia({ media: "print" });
    // Three sections, not four: the Trip tab is a working page, not a document. Its dive plan is rendered
    // as words under "Dive plan".
    await expect(popup.getByRole("heading", { name: "Dive plan", exact: true })).toHaveCount(1);
    await expect(
      popup.getByRole("heading", { name: staffCopy("trips.surfaces.manifest"), exact: true }),
    ).toHaveCount(1);
    await expect(
      popup.getByRole("heading", { name: staffCopy("trips.surfaces.prep"), exact: true }),
    ).toHaveCount(1);
    await expect(popup.getByRole("heading", { name: "Overview", exact: true })).toHaveCount(0);
    await expect(popup.getByRole("heading", { name: "Divers", exact: true })).toHaveCount(0);

    // The roster's names reach the paper. A CSS locator: a role locator cannot see what `display: none`
    // removed.
    await expect(
      popup.locator(".paper-sheet-frame [data-roll-call-name]", { hasText: "Priya Sharma" }),
    ).toBeVisible();
    await popup.emulateMedia({ media: "screen" });
    await popup.close();
  });

  // Printing is owned by Trip; the other tabs must not print only themselves. Its own test, so the popup
  // flow and these navigations do not share one budget.
  test("the departure's other tabs offer no print door of their own", async ({ page }) => {
    const tripId = await seededTripId(page, "blue-mantis", "Two-Tank Reef — Molasses & French");
    for (const tab of ["manifest", "prep"]) {
      await page.goto(`/shop/blue-mantis/trips/${tripId}/${tab}`);
      await expect(
        page.getByRole("button", { name: staffCopy("trips.about.printPacket") }),
      ).toHaveCount(0);
    }
  });
});

/**
 * The undo of a roster removal is stale by construction: the banner stays on screen while the world
 * moves. When the trip was cancelled meanwhile, staff are told to reinstate it first.
 * `bookings.restore.test.ts` pins the outcome; this drives the real screen.
 */
test.describe("undoing a removal after the trip is canceled", () => {
  signedInAsOwner();

  test("the stale undo refuses with the reinstate-first banner instead of re-seating a diver", async ({
    page,
  }) => {
    // Seven server round trips.
    test.setTimeout(60_000);
    const title = `Undo refusal charter ${e2eNow().getTime()}`;
    const diver = "Ursula Vance";

    await createTrip(page, {
      title,
      date: daysFromNow(6),
      departsAt: "09:00",
      returnsAt: "13:00",
      capacity: 6,
    });

    // Read the card's href: reading `page.url()` after a click races the streamed board.
    const link = await findTripOnBoard(page, "blue-mantis", title);
    const tripPath = await link.getAttribute("href");
    if (!tripPath) throw new Error(`no trip card found for ${title}`);

    await page.goto(`${tripPath}`);
    await openNewGuestForm(page);
    await page.getByLabel("Full name").fill(diver);
    await page
      .getByLabel(staffCopy("trips.fixList.facts.email"))
      .fill(`ursula-${e2eNow().getTime()}@example.com`);
    await page.getByRole("button", { name: staffCopy("trips.addDiver.addToTrip") }).click();
    await page.waitForURL(/\/trips\/[^/?#]+(?:[?#]|$)/);
    // Prefix match: with no email provider, the notice takes its "…waiver wasn't emailed" variant.
    await expect(
      page.getByRole("alert").filter({ hasText: staffCopy("trips.notices.diverAdded") }),
    ).toContainText(staffCopy("trips.notices.diverAdded"));

    // A cancel inside a refund window moves money, so the removal keeps its two-tap confirm.
    await openGuestFolio(page, diver);
    const row = await rosterRow(page, diver);
    // One state sync, then single clicks: the fixture settled hydration and the disclosure helpers check
    // `open` first.
    await expect(row).toBeVisible();
    await openBookingActions(row);
    await guestAction(row, "Cancel booking");
    await expect(
      row.getByRole("button", { name: staffCopy("trips.roster.removeBookingConfirmButton") }),
    ).toBeVisible();
    await row
      .getByRole("button", { name: staffCopy("trips.roster.removeBookingConfirmButton") })
      .click();
    const removedNotice = page
      .getByRole("status")
      .filter({ hasText: staffCopy("divers.file.sentKind.booking_cancelled") });
    await expect(removedNotice).toContainText(bookingRemovedCopy);
    const undo = removedNotice.getByRole("button", { name: "Undo" });
    await expect(undo).toBeVisible();

    // Another window stands the trip down; this page never reloads, so its undo now points at a cancelled
    // departure.
    const other = makeActivitySafe(await page.context().newPage());
    try {
      await other.goto(tripPath);
      // Standing a departure down lives in the About panel's call-off card.
      await openTripMore(other);
      await other
        .getByRole("button", { name: staffCopy("trips.about.cancel"), exact: true })
        .click();
      await other.getByRole("button", { name: staffCopy("trips.detail.cancelConfirm") }).click();
      await expect(
        other.getByRole("button", { name: staffCopy("trips.detail.reinstate") }),
      ).toBeVisible();
    } finally {
      await other.close();
    }

    await undo.click();
    await expect(page.getByRole("alert").filter({ hasText: "Couldn’t undo" })).toContainText(
      bookingRestoreCancelledCopy,
    );
    // Refused, not partially applied: the diver is still off the roster.
    await expect(page.getByRole("button", { name: diver, exact: true })).toHaveCount(0);
  });
});

/**
 * **No control on a departure page may need a sideways gesture on a phone.** Pixel captures cannot
 * tell a scrollable strip from a clipped one, so this asks the DOM, in both shipped locales: Spanish
 * runs widest.
 */
async function overflowingControls(page: import("@playwright/test").Page) {
  return page.evaluate(() =>
    [...document.querySelectorAll("nav")]
      .filter((nav) => nav.className.includes("rounded-inset") && nav.className.includes("gap-1"))
      .map((nav) => ({
        label: nav.getAttribute("aria-label"),
        overflow: nav.scrollWidth - nav.clientWidth,
        text: (nav.textContent ?? "").replace(/\s+/g, " ").trim(),
      }))
      .filter((row) => row.overflow > 0),
  );
}

/**
 * **How many lines one named track occupies.** A wrapped row has no overflow to measure. Scoped to one
 * `aria-label`: the departure's four tabs are meant to wrap to 2x2 at this width.
 */
async function trackLineCount(page: import("@playwright/test").Page, ariaLabel: string) {
  const nav = page.getByRole("navigation", { name: ariaLabel });
  await nav.waitFor();
  return nav.evaluate((element) => {
    const tops = [...element.querySelectorAll("[data-key]")].map((option) => {
      if (!(option instanceof HTMLElement)) throw new Error("not an HTML element");
      return option.offsetTop;
    });
    if (tops.length === 0) throw new Error("the track rendered no options");
    return new Set(tops).size;
  });
}

/** Every departure sub-page, measured at the narrowest viewport we design for. */
async function assertNoSidewaysScroll(
  page: import("@playwright/test").Page,
  tripPath: string,
  locale = "en-US",
) {
  await page.setViewportSize({ width: 390, height: 900 });
  for (const suffix of ["", "/manifest", "/prep"]) {
    await page.goto(`${tripPath}${suffix}`);
    // Deck owns checkpoint navigation; the Trip page and Gear draw the phase strip.
    if (suffix === "/manifest") await openDeckDetails(page, locale);
    const tabs =
      suffix === "/manifest"
        ? page.getByRole("navigation", {
            name: staffTranslator(locale)("manifest.checkpointNavAriaLabel"),
            exact: true,
          })
        : page.locator("[data-trip-phases]").first();
    await tabs.waitFor();
    expect(
      await tabs.evaluate((list) => list.scrollWidth - list.clientWidth),
      `${suffix || "/overview"} tabs`,
    ).toBeLessThanOrEqual(0);
    expect(await overflowingControls(page), `${suffix || "/overview"}`).toEqual([]);
  }
}

test.describe("a departure's tab strip on a phone", () => {
  signedInAsOwner();

  test("never needs a sideways drag, in English", async ({ page }) => {
    await assertNoSidewaysScroll(page, await seededTripPath(page));
  });

  test("keeps the manifest's checkpoint track on one line", async ({ page }) => {
    const tripPath = await seededTripPath(page);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${tripPath}/manifest`);
    await openDeckDetails(page);
    expect(await trackLineCount(page, "Roll-call checkpoint")).toBe(1);
  });
});

test.describe("a departure's tab strip on a phone, in Spanish", () => {
  // Negotiated through `Accept-Language`, as for a reader with no cookie.
  test.use({ locale: "es-ES" });
  signedInAsOwner();

  test("never needs a sideways drag either", async ({ page }) => {
    await assertNoSidewaysScroll(page, await seededTripPath(page), "es-ES");
  });

  // The full Spanish names run about 132px an option, too wide for three at 390px, so the track uses the short forms.
  test("keeps the checkpoint track on one line in Spanish too", async ({ page }) => {
    const tripPath = await seededTripPath(page);
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(`${tripPath}/manifest`);
    await openDeckDetails(page, "es-ES");
    expect(await trackLineCount(page, "Punto de control del pase de lista")).toBe(1);
  });
});

/** A departure to measure, found without reading staff copy: the Spanish run cannot look for English. */
async function seededTripPath(page: import("@playwright/test").Page): Promise<string> {
  return (await seededTrip(page)).path;
}

/** The same departure, with its title: shop data the Spanish run can read, and the seed's to choose. */
async function seededTrip(
  page: import("@playwright/test").Page,
): Promise<{ path: string; title: string }> {
  await page.goto("/shop/blue-mantis/schedule/board");
  // By the door's own hook: a row's flags link to the same trip's `#details` or manifest, and the door's
  // name is its `aria-label`. A caller that clicks wants `findTripOnBoard`, which needs a title.
  const link = page.locator("[data-week-board] a[data-departure-door]").first();
  await link.waitFor({ state: "attached" });
  return {
    path: ((await link.getAttribute("href")) ?? "").replace(/\/(guests|manifest|prep|log)$/, ""),
    title: ((await link.getAttribute("aria-label")) ?? "").trim(),
  };
}

/**
 * **The trip packet is a document, and nothing on it may look fillable**: a control printed beside a
 * diver's name records nothing. Invisible on screen and in a monochrome capture, so it is counted here.
 */
test.describe("the printed trip packet", () => {
  signedInAsOwner();

  test("carries no control a crew member could try to fill in", async ({ page }) => {
    const { path: tripPath, title } = await seededTrip(page);
    await page.goto(`${tripPath}?print=1`);
    // The packet's own heading — the destination's render, not a timing guess.
    await page
      .getByRole("heading", { name: staffCopy("manifest.medicalAlertsPrintedTitle") })
      .waitFor();

    // What the printer sees, which is not what the screen shows.
    await page.emulateMedia({ media: "print" });
    const controls = await page.evaluate(() => {
      const visible = (element: Element) => {
        const style = getComputedStyle(element);
        const box = element.getBoundingClientRect();
        return (
          style.display !== "none" &&
          style.visibility !== "hidden" &&
          box.width > 0 &&
          box.height > 0
        );
      };
      const found = [...document.querySelectorAll("button, select, textarea, input")].filter(
        visible,
      );
      // Named, not counted, so a failure says which control.
      return found.map((element) => {
        const fieldName = element.getAttribute("name");
        return `${element.tagName.toLowerCase()}: ${(element.textContent ?? "").trim().slice(0, 30) || fieldName || "(unnamed)"}`;
      });
    });
    expect(controls).toEqual([]);

    // On screen the packet is its paper too: no control is rendered.
    await page.emulateMedia({ media: "screen" });
    const rendered = await page.evaluate(() =>
      [...document.querySelectorAll(".paper-sheet-frame :is(button, select, textarea, input)")].map(
        (element) =>
          `${element.tagName.toLowerCase()}: ${(element.textContent ?? "").trim().slice(0, 30)}`,
      ),
    );
    expect(rendered).toEqual([]);
    await page.emulateMedia({ media: "print" });

    // The facts it exists for are still on it: the departure, the dive plan and the roster. The title
    // comes from the board: which departure leads is the seed's business.
    await expect(page.getByRole("heading", { name: title }).first()).toBeVisible();
    await expect(page.getByText(/Dive 1 ·/)).toBeVisible();
    await expect(page.getByText(/Souls on board/)).toBeVisible();
    // The missing-diver procedure, and the kit blanks the crew fills in by hand.
    await expect(
      page.getByRole("heading", { name: staffCopy("print.packet.missingHeading") }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: staffCopy("print.packet.kitHeading") }),
    ).toBeVisible();
    await expect(page.getByText(staffCopy("print.packet.firstAidKept"))).toBeVisible();
  });

  /**
   * **Nothing on the sheet is cut off by a page break**: a clipped overflow box on paper loses its
   * second half, and a split table must repeat its column names.
   */
  test("clips nothing at a page break, and repeats a split table's column names", async ({
    page,
  }) => {
    const tripPath = await seededTripPath(page);
    await page.goto(`${tripPath}?print=1`);
    await page
      .getByRole("heading", { name: staffCopy("manifest.medicalAlertsPrintedTitle") })
      .waitFor();
    await page.emulateMedia({ media: "print" });

    const clipped = await page.evaluate(() =>
      [...document.querySelectorAll(".paper-sheet-frame *")]
        // A screen-reader-only heading clips by design and holds no printed ink.
        .filter((element) => !element.classList.contains("sr-only"))
        .filter((element) => {
          const style = getComputedStyle(element);
          return style.overflowX === "hidden" || style.overflowY === "hidden";
        })
        // Named, not counted — see the assertion above.
        .map((element) => `${element.tagName.toLowerCase()}.${element.className}`.slice(0, 80)),
    );
    expect(clipped).toEqual([]);

    // Only a table the browser can fragment reprints its `<thead>`.
    const headerGroups = await page.evaluate(() =>
      [...document.querySelectorAll(".paper-sheet-frame thead")].map(
        (head) => getComputedStyle(head).display,
      ),
    );
    expect(headerGroups.length).toBeGreaterThan(0);
    expect(new Set(headerGroups)).toEqual(new Set(["table-header-group"]));
  });

  /** **The tank count is one line, on screen and on paper**: tiles pushed the packing list onto its own page. */
  test("says the tank count as one line on screen and on paper", async ({ page }) => {
    const tripPath = await seededTripPath(page);
    await page.goto(`${tripPath}/prep`);
    const tanks = page.getByRole("heading", { name: staffCopy("trips.clock.ready.tanks") });
    await tanks.waitFor();
    const section = page.locator("section").filter({ has: tanks });
    const line = section.getByText(/^\d+ tanks?(, air|: \d+ air, \d+ nitrox)$/);

    await expect(line).toBeVisible();
    // On paper it is the packet's prep sheet that carries it, as one line.
    await page.goto(`${tripPath}?print=1`);
    await page
      .getByRole("heading", { name: staffCopy("manifest.medicalAlertsPrintedTitle") })
      .waitFor();
    await page.emulateMedia({ media: "print" });
    await expect(
      page.locator(".paper-sheet").getByText(/^\d+ tanks?(, air|: \d+ air, \d+ nitrox)$/),
    ).toBeVisible();
    await page.emulateMedia({ media: "screen" });
  });
});
