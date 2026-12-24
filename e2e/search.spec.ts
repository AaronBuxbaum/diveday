import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, READ_ONLY, signedInAsOwner, test } from "./fixtures";
import { e2eNow } from "./helpers";

const staff = staffTranslator("en-US");

/**
 * READ_ONLY holds here: the command palette navigates, and the divers list filters from
 * the URL. Typing into either writes nothing.
 */

signedInAsOwner();

test("the command palette finds a diver by name and ⌘K jumps to a page shortcut", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/shop/blue-mantis");

  // The nav Search button opens the palette (phone users have no ⌘K).
  await page.getByRole("button", { name: "Search" }).click();
  const box = page.getByRole("combobox", { name: /Search divers/ });
  await expect(box).toBeFocused();

  await box.fill("Priya Sharma");
  // The query names one diver, so the first row is the answer card — her
  // next departure and its act (ADR 20260906-before-you-ask, decision 3) —
  // and the doors that ship render beneath it. Keyboard-only: the card is
  // active, so the record is one arrow down from the door, and Enter opens it.
  const options = page.getByRole("option");
  await expect(options.first()).toContainText("Priya Sharma");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  const option = page.getByRole("option", { name: "Priya Sharma", exact: true });
  await expect(option).toBeVisible();
  await option.click();
  // A diver opens their record (ADR 20261001-logbook).
  await expect(page).toHaveURL(/\/shop\/blue-mantis\/divers\/[a-f0-9-]+$/);
  await expect(page.getByRole("heading", { level: 1, name: "Priya Sharma" })).toBeVisible();

  // ⌘K reopens the palette anywhere, and a "Go to" shortcut jumps to a page.
  await page.keyboard.press("ControlOrMeta+k");
  const reopened = page.getByRole("combobox", { name: /Search divers/ });
  await expect(reopened).toBeFocused();
  // "Not ready" is not a destination any more — it was a page, then Today's
  // by-departure view, and the shop home is now one chronological spine where a
  // blocked diver is a row on their boat's station (ADR
  // 20260827-clearwater-surface-language, decision 4). The palette offers no
  // second row landing on Today's own URL.
  await reopened.fill("Not ready");
  await expect(page.getByRole("option", { name: "Not ready" })).toHaveCount(0);
  await reopened.fill("Today");
  await page.getByRole("option", { name: "Today" }).first().click();
  await expect(page).toHaveURL(/\/shop\/blue-mantis$/);
});

test("the command palette also finds dive sites, courses, and every gated nav destination", {
  tag: READ_ONLY,
}, async ({ page }) => {
  // **Thirteen navigations against a budget sized for one or two** (issue
  // #1113). This is not a race being papered over: across three failures it
  // died at a *different* destination each time and passed end to end with
  // every assertion satisfied when given room, which is the signature of a
  // test doing thirteen times its neighbours' work rather than one racing
  // something. `dive-sites.spec.ts` and `role-permissions.spec.ts` size
  // theirs from the same aggregate-cost reasoning, and
  // `check-e2e-hygiene.test.mjs` says outright that a per-test budget is
  // policy rather than a sleep — unlike `waitForTimeout`, this waits for
  // nothing and hides nothing.
  //
  // The loop below is a `test.step` per destination, which is the other half
  // of what made this hard to read: a failure used to name an arbitrary
  // destination with no way to tell it from the twelve that passed. Now the
  // report names the one that broke.
  test.setTimeout(45_000);
  await page.goto("/shop/blue-mantis");
  await page.getByRole("button", { name: "Search" }).click();
  const box = page.getByRole("combobox", { name: /Search divers/ });

  await box.fill("Spiegel Grove");
  const siteOption = page.getByRole("option", { name: "Spiegel Grove", exact: true });
  await expect(siteOption).toBeVisible();
  await siteOption.click();
  await expect(page).toHaveURL(/\/dive-sites\/[a-f0-9-]+$/);

  await page.keyboard.press("ControlOrMeta+k");
  const reopened = page.getByRole("combobox", { name: /Search divers/ });
  await reopened.fill("Open Water Diver");
  const courseOption = page.getByRole("option", { name: "Open Water Diver", exact: true });
  await expect(courseOption).toBeVisible();
  await courseOption.click();
  await expect(page).toHaveURL(/\/courses\/[^/]+\/edit$/);

  // The owner role sees every gated destination, including the reports/promos
  // pair that's hidden from non-owner/manager staff.
  await page.keyboard.press("ControlOrMeta+k");
  const shortcuts = page.getByRole("combobox", { name: /Search divers/ });
  for (const [query, urlPattern] of [
    ["Crew schedule", /\/staffing$/],
    ["Dive sites", /\/dive-sites$/],
    ["Courses", /\/courses$/],
    ["Reviews", /\/reviews$/],
    ["Reports", /\/reports$/],
    ["Discounts", /\/promos$/],
    // Both used to exist in only one of the palette/nav pair; they come from
    // the shared destination registry now, so each is reachable from both.
    ["Orders", /\/orders$/],
    ["Team", /\/settings\/team$/],
    // The global seat-a-diver door. It was hand-written into the palette
    // itself until it earned a registry entry of its own, so this row proves
    // the palette reads the shared destination registry. Not that the nav
    // does: `addBooking` is `navGroup: null` (it is an action, and the board
    // keeps its own button), so no header tab has ever named it.
    ["Add a booking", /\/shop\/blue-mantis\?call=1$/],
  ] as const) {
    await test.step(query, async () => {
      await shortcuts.fill(query);
      await page.getByRole("option", { name: query, exact: true }).click();
      await expect(page).toHaveURL(urlPattern);
      await page.keyboard.press("ControlOrMeta+k");
    });
  }
});

/**
 * **Type what the page calls itself, not what the tab calls it.**
 *
 * The "Go to" rows are built from the nav's vocabulary, and a page that wears
 * another name is reachable by that name too — a staffer who typed what they
 * read on the page used to get nothing back (issue #824). The row still *says*
 * the nav label: two names on one row is a list you have to read twice. Inbox
 * and Money are the case now (ADR 20261001-logbook): every page in them wears
 * the section's name, and the name finds the section's lead tab.
 */
test("the command palette finds a page by the headline it wears", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/shop/blue-mantis");
  await page.getByRole("button", { name: "Search" }).click();
  const box = page.getByRole("combobox", { name: /Search divers/ });

  for (const [headline, label, urlPattern] of [
    ["Dive sites", "Dive sites", /\/dive-sites$/],
    ["Money", "Orders", /\/orders$/],
    ["Inbox", "Messages", /\/inbox$/],
  ] as const) {
    await box.fill(headline);
    const option = page.getByRole("option", { name: label, exact: true });
    await expect(option).toBeVisible();
    await option.click();
    await expect(page).toHaveURL(urlPattern);
    await expect(page.getByRole("heading", { level: 1, name: headline })).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
  }
});

/**
 * "Add diver" matches every query by construction — it offers to create a
 * person named whatever you typed — so left in the Divers group it outranked
 * real commands: typing "Sign out" proposed creating a diver called "Sign out"
 * above the actual Sign out row, and Enter took it.
 */
test("the command palette keeps Add diver last, under every real match", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/shop/blue-mantis");
  await page.getByRole("button", { name: "Search" }).click();
  const box = page.getByRole("combobox", { name: /Search divers/ });
  // Scoped to the palette: the shop home's own `<select>` controls contribute
  // native `<option>` elements, which carry the same implicit role.
  const options = page.getByRole("dialog").getByRole("option");

  await box.fill("Sign out");
  await expect(options.last()).toHaveAccessibleName("Add diver");
  await expect(options.first()).toHaveAccessibleName("Sign out");

  // A query that matches a real diver puts them above it too, so the first
  // Enter never lands on "create a second Priya".
  await box.fill("Priya");
  await expect(options.first()).toHaveAccessibleName(/Priya Sharma/);
  await expect(options.last()).toHaveAccessibleName("Add diver");
});

/**
 * **Today's boat, not October's.** `trips` is a forward-looking table, so the
 * trips group's old `desc(startsAt)` sort spent all eight of its slots on the
 * furthest-future matches: the departure sailing this afternoon — the single
 * most likely reason anyone opens the palette and types a trip name — was
 * truncated out of the results entirely (issue #772). The shop runs the same
 * charter over and over, so the title alone cannot tell the departures apart;
 * the date on the row is what says which one the ordering picked.
 */
test("the palette's trip results lead with the departure nearest to now", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/shop/blue-mantis");
  await page.getByRole("button", { name: "Search" }).click();
  const box = page.getByRole("combobox", { name: /Search divers/ });
  const options = page.getByRole("dialog").getByRole("option");

  // A title the demo shop reuses across a run of past departures and one that
  // sails today, so this asserts which of them the eight slots go to.
  await box.fill("Molasses & French");
  await expect(options.first()).toHaveAccessibleName("Two-Tank Reef — Molasses & French");

  // Composed from the frozen clock rather than written out, so the spec keeps
  // meaning the same thing when that instant moves — the shop's own zone,
  // because that is the zone the row renders in.
  const today = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "America/New_York",
  }).format(e2eNow());
  await expect(options.first()).toContainText(today);
});

test("the divers list filters live as you type, no submit", { tag: READ_ONLY }, async ({
  page,
}) => {
  await page.goto("/shop/blue-mantis/divers");
  const search = page.getByRole("searchbox", { name: staff("divers.list.searchDiversLabel") });
  // The extended roster is well past one default page, sorted alphabetically —
  // Priya isn't on it unsearched. Confirm the unfiltered roster loaded at all
  // (the first alphabetical name is a stable enough proxy), then exercise the
  // live filter that actually finds her.
  await expect(page.getByRole("link", { name: "Adaeze Nwosu", exact: true })).toBeVisible();

  await search.fill("zzz-no-such-diver");
  await expect(page.getByText(staff("divers.list.noDiversMatchView"))).toBeVisible();

  await search.fill("Priya");
  await expect(page.getByRole("link", { name: "Priya Sharma", exact: true })).toBeVisible();
});

test("the staff 404 carries the search, so a dead link is a door", {
  tag: READ_ONLY,
}, async ({ page }) => {
  // UX review 2026-10-10, item 38: "We couldn't find that page · Back to
  // Today" was a dead end. The page renders outside the staff shell, so the
  // palette is mounted as a field of its own under the message.
  await page.goto("/shop/blue-mantis/no-such-page");
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: staff("shared.notFound.heading") })).toBeVisible();
  await main.getByRole("button", { name: staff("shared.commandPalette.search") }).click();
  const box = page.getByRole("combobox", { name: /Search divers/ });
  await expect(box).toBeFocused();
  await box.fill("Priya Sharma");
  await page.getByRole("option", { name: "Priya Sharma", exact: true }).click();
  await expect(page).toHaveURL(/\/shop\/blue-mantis\/divers\/[a-f0-9-]+$/);
});

const searchCopy = staffTranslator("en-US");

test("the palette cannot activate a previous record while the next query is pending", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/shop/blue-mantis");
  await page.getByRole("button", { name: staff("shared.commandPalette.search") }).click();
  const box = page.getByRole("combobox", { name: /Search divers/ });
  const dialog = page.getByRole("dialog");
  await box.fill("Priya Sharma");
  await expect(dialog.getByRole("option", { name: "Priya Sharma", exact: true })).toBeVisible();
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/search?q=zz-pending", async (route) => {
    await blocked;
    await route.fulfill({
      json: {
        divers: [],
        trips: [],
        diveSites: [],
        courses: [],
        orders: [],
        gear: [],
        workOrders: [],
      },
    });
  });
  try {
    await box.fill("zz-pending");
    await expect(
      dialog.getByText(searchCopy("shared.commandPalette.searching"), { exact: true }).last(),
    ).toBeVisible();
    await expect(dialog.getByRole("option", { name: "Priya Sharma", exact: true })).toHaveCount(0);
    await expect(
      dialog.getByRole("option", { name: searchCopy("shared.commandPalette.addDiver") }),
    ).toHaveCount(0);
    await box.press("Enter");
    await expect(box).toBeVisible();
    await expect(page).toHaveURL(/\/shop\/blue-mantis$/);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});

test("a failed palette search offers retry and only successful lookup offers Add diver", {
  tag: READ_ONLY,
}, async ({ page }) => {
  await page.goto("/shop/blue-mantis");
  await page.route("**/api/search?q=zz-retry", (route) => route.fulfill({ status: 503, body: "" }));
  await page.getByRole("button", { name: staff("shared.commandPalette.search") }).click();
  const box = page.getByRole("combobox", { name: /Search divers/ });
  const dialog = page.getByRole("dialog");
  await box.fill("zz-retry");
  await expect(
    dialog.getByText(searchCopy("shared.commandPalette.searchFailed"), { exact: true }).last(),
  ).toBeVisible();
  await expect(
    dialog.getByRole("option", { name: searchCopy("shared.commandPalette.addDiver") }),
  ).toHaveCount(0);
  await expect(
    dialog.getByText(searchCopy("shared.commandPalette.emptyNoMatches"), { exact: true }),
  ).toHaveCount(0);
  await page.unroute("**/api/search?q=zz-retry");
  await dialog
    .getByRole("button", { name: searchCopy("shared.commandPalette.retry"), exact: true })
    .click();
  await expect(
    dialog.getByRole("option", { name: searchCopy("shared.commandPalette.addDiver") }),
  ).toBeVisible();
  await expect(
    dialog.getByText(searchCopy("shared.commandPalette.emptyNoMatches"), { exact: true }).last(),
  ).toBeVisible();
});
