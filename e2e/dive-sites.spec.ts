import type { Page } from "@playwright/test";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, makeActivitySafe, signedInAsOwner, test } from "./fixtures";
import {
  daysFromNow,
  e2eNow,
  findTripOnBoard,
  openIfClosed,
  openTripAbout,
  openTripAboutRow,
  openTripMore,
} from "./helpers";
import { seedFacts } from "./shop-facts";

const SITE_TIP = "Look along the sandy edge for turtles resting below the coral heads.";
const ROUTE_NOTE = "Out along the ledge, home over the sand.";
const MOORING_NOTE = "The mooring ball moved south. Brief the swim-through first.";

const staffCopy = staffTranslator("en-US");

async function waitForCatalogControl(page: Page): Promise<void> {
  const views = page.getByRole("navigation", { name: staffCopy("diveSites.list.viewsLabel") });
  // This track's layout can change during a click: wait for its measured pill first.
  await expect(views.locator(':scope > span[aria-hidden="true"]')).toHaveCSS("opacity", "1");
}

/** Open one of the briefing's closed sections; closed rows still post with Save. */
const section = (page: Page, id: string) =>
  // Visible only: a page a save navigated away from can stay mounted, hidden, in Activity.
  page.locator(`details#briefing-${id}`).filter({ visible: true });
const openSection = (page: Page, id: string) => openIfClosed(section(page, id));

test.describe("staff", () => {
  signedInAsOwner();

  test("template replacement shows current values before applying and preserves the one-time Undo", async ({
    page,
  }) => {
    await page.goto("/shop/blue-mantis/dive-sites");
    await page.getByRole("link", { name: "Molasses Reef", exact: true }).first().click();
    const current = await page
      .locator('textarea[name="description"]')
      .filter({ visible: true })
      .inputValue();
    const comparison = page.locator("details#briefing-template").filter({ visible: true });
    await openIfClosed(comparison);
    await expect(
      comparison
        .getByText(staffCopy("diveSites.edit.templateUpdates.current"), { exact: true })
        .first(),
    ).toBeVisible();
    await expect(comparison.getByText(current, { exact: true }).first()).toBeVisible();
    page.once("dialog", (dialog) => dialog.accept());
    const replacement = page.waitForURL(/notice=template-replaced/);
    await comparison
      .getByRole("button", {
        name: staffCopy("diveSites.edit.templateUpdates.replaceCopy"),
        exact: true,
      })
      .click();
    await replacement;
    const undo = page.waitForURL(/notice=template-undone/);
    await page
      .getByRole("button", { name: staffCopy("diveSites.edit.templateUpdates.undo"), exact: true })
      .click();
    await undo;
    await expect(
      page.locator('textarea[name="description"]').filter({ visible: true }),
    ).toHaveValue(current);
  });

  test("staff reuses a dive-site briefing on a trip that divers can explore", async ({
    page: staff,
    browser,
    workerBaseURL,
  }) => {
    let page = staff;
    // Many sequential navigations and status waits: site, copy, trip, crew prediction.
    test.setTimeout(30_000);
    const siteName = `Turtle Garden ${e2eNow().getTime()}`;
    const tripTitle = `Turtle Garden charter ${e2eNow().getTime()}`;

    await page.goto("/shop/blue-mantis/dive-sites");
    await page.getByRole("link", { name: "Add a dive site" }).click();
    await page.getByLabel("Name").fill(siteName);
    await page.getByRole("textbox", { name: "Location" }).fill("Key Largo");
    await openSection(page, "forecast");
    await page.getByLabel("Latitude").fill("25.123");
    await page.getByLabel("Longitude").fill("-80.321");
    await openSection(page, "underwater");
    await page.getByLabel("What might divers see?").fill("Green turtles · spotted eagle rays");
    await page.getByLabel("Underwater briefing").fill(SITE_TIP);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: siteName })).toBeVisible();

    await page.goto("/shop/blue-mantis/schedule/board?add=full");
    await page.getByLabel("What is it").fill(tripTitle);
    // By name: the expanded panel keeps the quick row's hidden "Dive site" select, which a label match
    // finds first.
    await page.locator('select[name="dive-1-siteId"]').selectOption({ label: siteName });
    await page.getByLabel("Date").fill(daysFromNow(5));
    await page.getByLabel("Departs").fill("09:00");
    await page.getByLabel("Returns").fill("12:00");
    await page.getByRole("button", { name: "Put it on the board" }).click();
    await expect(page.getByRole("status")).toBeVisible(); // created banner ⇒ the redirect settled
    await page.goto("/shop/blue-mantis/schedule/board");
    await page
      .locator("li")
      .filter({ hasText: tripTitle })
      // Exact: an unpriced trip's card also carries a "Set a price for {title}" link.
      .getByRole("link", { name: tripTitle, exact: true })
      .click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/trips\/[0-9a-f-]+$/);

    await openTripAbout(page);
    await openTripAboutRow(page, "Conditions");
    await page
      .getByLabel("Conditions overview")
      .fill("Warm water and an easy morning are expected.");
    await page.getByLabel("Water temp °F").fill("81");
    await page.getByLabel("Visibility ft").fill("60");
    await page.getByRole("button", { name: "Publish crew prediction" }).click();
    await expect(page.getByRole("status")).toContainText("Crew prediction published");

    // Staff are routed to the trip editor, so read the public briefing signed out.
    const visitorContext = await browser.newContext({ baseURL: workerBaseURL });
    page = makeActivitySafe(await visitorContext.newPage());
    await page.goto("/s/blue-mantis");
    // Scoped to the trip list, the page's one stable anchor for departures.
    await page
      .getByRole("list", { name: "Upcoming trips" })
      .locator("li")
      .filter({ hasText: tripTitle })
      .getByRole("link")
      .click();
    // The site names itself in a `<span>` inside its ledger row, read off the dive list: the log-entry
    // preview under it names the day's sites too.
    await expect(page.getByRole("heading", { name: "The day" })).toBeVisible();
    await expect(
      page
        .locator("section")
        .filter({ has: page.getByRole("heading", { name: "The day" }) })
        .getByRole("list")
        .first()
        .getByText(siteName),
    ).toBeVisible();
    // A shop writes a site's briefing once and every departure at that site carries it (ADR
    // 20260813-dive-site-briefings-are-the-shops-own-words). The prose sits behind the pitch's one door.
    await page.getByRole("heading", { name: "The rest of the briefing" }).click();
    await expect(page.getByText("Green turtles · spotted eagle rays")).toBeVisible();
    await expect(page.getByText(SITE_TIP)).toBeVisible();
    // Each reading is one span with its own noun ("27°C water"); the Key Largo demo reads in °F.
    await expect(page.getByText("81°F water")).toBeVisible();
    await expect(page.getByText("60 ft visibility")).toBeVisible();
    // To the minute, not the second: a forecast is accurate to hours. The clause shares its paragraph
    // with the crew note, so this reads the whole sentence.
    const forecastNote = page.getByText(/Forecast supplied by the crew/);
    await expect(forecastNote).toBeVisible();
    const noteText = await forecastNote.innerText();
    expect(noteText).toMatch(/Updated /);
    expect(noteText).not.toMatch(/\d{1,2}:\d{2}:\d{2}/);

    await visitorContext.close();
  });

  test("staff can return a crew prediction to the automated outlook", async ({ page }) => {
    await (await findTripOnBoard(page, "blue-mantis", /Two-Tank Reef/)).click();
    await openTripAbout(page);
    await openTripAboutRow(page, "Conditions");
    await page
      .getByLabel("Conditions overview")
      .fill("Warm water and an easy morning are expected.");
    await page.getByLabel("Water temp °F").fill("81");
    await page.getByLabel("Visibility ft").fill("60");
    await page.getByRole("button", { name: "Publish crew prediction" }).click();
    await expect(page.getByRole("status")).toContainText("Crew prediction published");

    await page.getByRole("button", { name: "Return to automated outlook" }).click();
    await expect(page.getByRole("status")).toContainText("Crew prediction cleared");
    // The clear's notice forces the disclosure open; a click would close it again.
    await expect(page.getByLabel("Water temp °F")).toHaveValue("");
    await expect(page.getByLabel("Visibility ft")).toHaveValue("");
  });

  test("staff can cancel and reinstate a departure", async ({ page }) => {
    await (await findTripOnBoard(page, "blue-mantis", /Two-Tank Reef/)).click();
    const more = await openTripMore(page);
    await more.getByRole("button", { name: "Cancel this trip", exact: true }).click();
    await more.getByRole("button", { name: "Yes, cancel this trip" }).click();
    await expect(page.getByRole("button", { name: "Reinstate trip" })).toBeVisible();
  });

  test("staff find a site by name or location instead of scrolling the whole library", async ({
    page,
  }) => {
    // Five server round-trips with their own settles, not one slow step.
    test.setTimeout(30_000);
    // `<main>` is the scope: the staff chrome's own menus sit outside it.
    const library = page.getByRole("main");
    const rows = library.getByRole("listitem");
    // No Search button: a query is submitted with Enter.
    const search = page.getByLabel("Find a site");

    await page.goto("/shop/blue-mantis/dive-sites");
    // `locator.count()` does not retry, so it would count the `loading.tsx` skeleton's zero rows.
    await expect(rows.first()).toBeVisible();
    const seededCount = await rows.count();
    expect(seededCount).toBeGreaterThan(1);

    // A name search narrows the ledger and says so in the URL, so a found site is a sendable link.
    await search.fill("spiegel");
    await search.press("Enter");
    await expect(page).toHaveURL(/\?q=spiegel/);
    await expect(rows).toHaveCount(1);
    await expect(library.getByRole("link", { name: "Spiegel Grove", exact: true })).toBeVisible();
    // `exact: true` is case-sensitive and whole-string, so a raw enum like "advanced open water" fails;
    // a bare `getByText` is a case-insensitive substring match.
    await expect(library.getByText("Advanced Open Water · Deep", { exact: true })).toBeVisible();

    // Location is searchable too: "Dry Rocks" is in no site's name.
    await search.fill("dry rocks");
    await search.press("Enter");
    await expect(rows).toHaveCount(1);
    await expect(
      library.getByRole("link", { name: "Christ of the Abyss", exact: true }),
    ).toBeVisible();

    // A search matching nothing says so, not the "start your first site" pitch.
    await search.fill("nowhere in particular");
    await search.press("Enter");
    await expect(page.getByText("No sites match")).toBeVisible();
    await expect(page.getByText("Start with a site your crew knows well")).toHaveCount(0);

    await page.getByRole("link", { name: "Clear search" }).click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/dive-sites$/);
    await expect(rows).toHaveCount(seededCount);
    await expect(search).toHaveValue("");
    await expect(page.getByRole("link", { name: "Clear search" })).toHaveCount(0);

    // One screenful has no pager; `src/db/sites/dive-sites.test.ts` pins paging at real volume.
    await expect(page.getByRole("navigation", { name: "Dive-site pages" })).toHaveCount(0);
    // A stale bookmark past the end lands on the last real page (ADR 20260803-one-pagination-model).
    await page.goto("/shop/blue-mantis/dive-sites?page=99");
    await expect(page.getByRole("heading", { level: 1, name: "Dive sites" })).toBeVisible();
    await expect(rows).toHaveCount(seededCount);
  });

  test("a site with no location yet says so instead of leaving the line blank", async ({
    page,
  }) => {
    // "Location to add" comes from the bundle.
    const siteName = `Unplaced Ledge ${e2eNow().getTime()}`;
    await page.goto("/shop/blue-mantis/dive-sites/new");
    await page.getByLabel("Name").fill(siteName);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: siteName })).toBeVisible();

    await page.goto(`/shop/blue-mantis/dive-sites?q=${encodeURIComponent(siteName)}`);
    const row = page.getByRole("main").getByRole("listitem");
    await expect(row).toHaveCount(1);
    // Once, on the row's one meta line.
    await expect(row.getByText("Location to add")).toBeVisible();
  });

  test("Save says what is unsaved in a briefing", async ({ page }) => {
    // One Save that says what it still owes (ADR 20260827-the-shops-shelves); everyday sections stand
    // open and the rest are closed rows.
    await page.goto("/shop/blue-mantis/dive-sites");
    await page.getByRole("link", { name: "Molasses Reef", exact: true }).first().click();
    await page.getByRole("heading", { level: 1, name: "Molasses Reef" }).waitFor();
    await expect(page.getByRole("navigation", { name: "Sections", exact: true })).toHaveCount(0);

    await expect(page.getByText(/Unsaved changes/)).toHaveCount(0);
    await expect(page.locator("form[data-hydrated]")).toHaveCount(1);

    // A closed row opens from its fragment, so a link to one still lands.
    await page.goto(`${page.url().split("#")[0]}#briefing-photos`);
    await expect(section(page, "photos")).toHaveAttribute("open", "");
    await expect(page.locator("form[data-hydrated]")).toHaveCount(1);

    // One edit names its section by name; a second stops naming and counts.
    await page
      .getByRole("textbox", { name: "Location" })
      .fill("Key Largo National Marine Sanctuary");
    await expect(page.getByText("Unsaved changes in The site")).toBeVisible();
    await page.getByLabel("Depth note").fill("Shallow ledge, then the wall");
    await expect(page.getByText("Unsaved changes in 2 sections")).toBeVisible();
  });

  test("a shop draws the route it swims, and a diver reads it on the briefing", async ({
    page,
  }) => {
    // A shop draws its own site's route from nothing (ADR 20260809-shop-drawn-dive-routes).
    test.setTimeout(30_000);
    const siteName = `Drawn Ledge ${e2eNow().getTime()}`;
    const tripTitle = `Drawn Ledge charter ${e2eNow().getTime()}`;

    await page.goto("/shop/blue-mantis/dive-sites/new");
    await page.getByLabel("Name").fill(siteName);
    // No coordinates yet: the editor says there is no frame rather than centring on a guess.
    await openSection(page, "route");
    await expect(page.getByText(/Fill in the GPS location above/)).toBeVisible();

    await openSection(page, "forecast");
    await page.getByLabel("Latitude").fill("25.101");
    await page.getByLabel("Longitude").fill("-80.404");
    // Typing the pair is enough: the frame follows the boxes, no save needed.
    const map = page.getByRole("button", {
      name: "Map — click to add a route waypoint",
    });
    await expect(map).toBeVisible();
    await expect(page.getByText("Click where the dive starts.")).toBeVisible();

    await map.click({ position: { x: 60, y: 200 } });
    await expect(page.getByText(/One waypoint down/)).toBeVisible();
    await map.click({ position: { x: 200, y: 90 } });
    await map.click({ position: { x: 340, y: 210 } });
    await expect(page.getByText(/^3 waypoints/)).toBeVisible();

    await page.getByRole("button", { name: "Undo point" }).click();
    await expect(page.getByText(/^2 waypoints/)).toBeVisible();
    await map.click({ position: { x: 340, y: 210 } });

    await page.getByLabel("What the route is called").fill("Ledge and back");
    await page.getByLabel("One line about the route").fill(ROUTE_NOTE);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: siteName })).toBeVisible();

    // Saved and read back: the page opens on its everyday sections, so the route's row opens first.
    await openSection(page, "route");
    await expect(page.getByLabel("What the route is called")).toHaveValue("Ledge and back");
    await expect(page.getByText(/^3 waypoints/)).toBeVisible();

    await page.goto("/shop/blue-mantis/schedule/board?add=full");
    await page.getByLabel("What is it").fill(tripTitle);
    // By name: the collapsed quick row keeps its own hidden "Dive site" select.
    await page.locator('select[name="dive-1-siteId"]').selectOption({ label: siteName });
    await page.getByLabel("Date").fill(daysFromNow(5));
    await page.getByLabel("Departs").fill("09:00");
    await page.getByLabel("Returns").fill("12:00");
    await page.getByRole("button", { name: "Put it on the board" }).click();
    await expect(page.getByRole("status")).toBeVisible(); // created banner ⇒ the redirect settled

    // By the trip's id from the board: the public schedule pages a busy board by month.
    await page.goto("/shop/blue-mantis/schedule/board");
    await page
      .locator("li")
      .filter({ hasText: tripTitle })
      .getByRole("link", { name: tripTitle, exact: true })
      .click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/trips\/[0-9a-f-]+$/);
    const tripId = page.url().split("/").pop();
    await page.goto(`/s/blue-mantis/trips/${tripId}`);
    await page.getByRole("heading", { name: "The rest of the briefing" }).click();
    await expect(page.getByText("Ledge and back")).toBeVisible();
    await expect(page.getByText(ROUTE_NOTE)).toBeVisible();
    // The fixture refuses the map's reachability probe, so the frame stays hidden and the route draws
    // alone, as on a boat with no signal.
    const terrain = page.locator("figure [data-map-reachable]");
    await expect(terrain).toHaveAttribute("data-map-reachable", "false");
    await expect(terrain).toBeHidden();
  });

  test("a half-entered GPS location is named as the reason, and nothing typed is lost", async ({
    page,
  }) => {
    // A rejected briefing keeps every value and names the rule that refused it: both coordinates or
    // neither.
    test.setTimeout(30_000);
    const siteName = `Half Point ${e2eNow().getTime()}`;

    await page.goto("/shop/blue-mantis/dive-sites/new");
    await page.getByLabel("Name").fill(siteName);
    await page.getByRole("textbox", { name: "Location" }).fill("Key Largo");
    await openSection(page, "underwater");
    await page.getByLabel("What might divers see?").fill("Green turtles");
    await openSection(page, "forecast");
    await page.getByLabel("Latitude").fill("25.123"); // …and no longitude.
    await page.getByRole("button", { name: "Save", exact: true }).click();

    // Not `getByRole("alert")` — Next's own route announcer is one too.
    const refusal = page.getByText(/Add both GPS coordinates/);
    await expect(refusal).toBeVisible();
    // Inside the form, near Save, not in a banner a screen above it.
    await expect(page.locator("form").filter({ has: refusal })).toHaveCount(1);
    await expect(page).toHaveURL(/\/dive-sites\/new$/);
    await expect(page.getByLabel("Name")).toHaveValue(siteName);
    await expect(page.getByRole("textbox", { name: "Location" })).toHaveValue("Key Largo");
    await expect(page.getByLabel("What might divers see?")).toHaveValue("Green turtles");
    await expect(page.getByLabel("Latitude")).toHaveValue("25.123");

    await page.getByLabel("Longitude").fill("-80.321");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: siteName })).toBeVisible();

    await openSection(page, "forecast");
    await page.getByLabel("Longitude").fill("");
    await openSection(page, "underwater");
    await page.getByLabel("Underwater briefing").fill("Turtles rest below the coral heads.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // Not `getByRole("alert")` — Next's own route announcer is one too.
    await expect(page.getByText(/Add both GPS coordinates/)).toBeVisible();
    await expect(page.getByLabel("Underwater briefing")).toHaveValue(
      "Turtles rest below the coral heads.",
    );
    await expect(page.getByLabel("Latitude")).toHaveValue("25.123");
  });

  test("a name the shop already uses is refused on the form, not as an error page", async ({
    page,
  }) => {
    // The one rule the form's parse cannot check, `dive_sites_shop_name_unique`, answered like the GPS
    // rule instead of a 500.
    test.setTimeout(30_000);
    const taken = `Twin Ledges ${e2eNow().getTime()}`;

    await page.goto("/shop/blue-mantis/dive-sites/new");
    await page.getByLabel("Name").fill(taken);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: taken })).toBeVisible();

    await page.goto("/shop/blue-mantis/dive-sites/new");
    await page.getByLabel("Name").fill(taken);
    await page.getByRole("textbox", { name: "Location" }).fill("Key Largo");
    await page.getByRole("button", { name: "Save", exact: true }).click();

    // Not `getByRole("alert")` — Next's own route announcer is one too.
    const refusal = page.getByText(/already goes by that name/);
    await expect(refusal).toBeVisible();
    await expect(page.locator("form").filter({ has: refusal })).toHaveCount(1);
    await expect(page).toHaveURL(/\/dive-sites\/new$/);
    await expect(page.getByRole("textbox", { name: "Location" })).toHaveValue("Key Largo");
    await page.getByLabel("Name").fill(`${taken} south`);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: `${taken} south` })).toBeVisible();
  });

  test("staff import a DiveDay catalog site and it lands in the shop's own library", async ({
    page,
  }) => {
    // The seed publishes Molasses Reef at v3, and the demo shop holds a copy imported at v1, so the
    // library offers an update, and importing again makes a second, independent site, named
    // "Molasses Reef 2" because `dive_sites_shop_name_unique` holds and an import cannot choose a name.
    const library = page.getByRole("main");
    const existing = library.getByRole("link", { name: "Molasses Reef", exact: true });
    const imported = library.getByRole("link", { name: "Molasses Reef 2", exact: true });
    // `.first()`: the assertion is that the library offers an update, not that exactly one row does.
    const updateReady = library
      .getByText(staffCopy("diveSites.list.templateUpdateReady"), { exact: true })
      .first();

    await page.goto("/shop/blue-mantis/dive-sites");
    await expect(existing).toHaveCount(1);
    await expect(imported).toHaveCount(0);
    await expect(updateReady).toBeVisible();
    // A site at the published version says nothing about where it came from.
    await expect(library.getByText(/DiveDay template v/)).toHaveCount(0);

    // The catalog is the other half of the Your sites / DiveDay catalog toggle.
    await waitForCatalogControl(page);
    const catalogDoor = page.getByRole("link", { name: "DiveDay catalog", exact: true });
    await expect(catalogDoor).toHaveCount(1);
    await catalogDoor.click();
    await expect(
      page.getByRole("heading", { level: 1, name: "DiveDay common dive sites" }),
    ).toBeVisible();
    // The toggle sits in the map's bottom-left corner at the same 12px (plus the 1px border) the
    // map's own switch keeps at top-right, and its two options sit side by side.
    await waitForCatalogControl(page);
    const toggle = page.getByRole("navigation", { name: staffCopy("diveSites.list.viewsLabel") });
    const mapBox = await page.getByTestId("map-container").boundingBox();
    const toggleBox = await toggle.boundingBox();
    const [libraryBox, catalogBox] = await Promise.all(
      ["Your sites", "DiveDay catalog"].map((name) =>
        toggle.getByText(name, { exact: true }).boundingBox(),
      ),
    );
    if (!(mapBox && toggleBox && libraryBox && catalogBox)) throw new Error("no geometry");
    expect(toggleBox.x - mapBox.x).toBeCloseTo(13, 0);
    expect(mapBox.y + mapBox.height - (toggleBox.y + toggleBox.height)).toBeCloseTo(13, 0);
    expect(Math.abs(libraryBox.y - catalogBox.y)).toBeLessThan(2);
    // Exact: other templates' prose mentions Molasses Reef too.
    const template = page
      .locator("li")
      .filter({ has: page.getByText("Molasses Reef", { exact: true }) })
      .filter({ visible: true });
    await expect(template.getByText("Template v3")).toBeVisible();

    await expect(template.getByRole("button", { name: "Import to my library" })).toHaveCount(0);
    await template.getByRole("link", { name: "Molasses Reef", exact: true }).click();
    await expect(page).toHaveTitle("Molasses Reef — DiveDay");
    await page.getByRole("button", { name: "Import to my library" }).click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/dive-sites\/[0-9a-f-]+/);
    await expect(
      page.getByRole("heading", { level: 1, name: "Molasses Reef 2", exact: true }),
    ).toBeVisible();

    await expect(page).toHaveTitle("Molasses Reef 2 — DiveDay");
    await page.getByRole("main").getByRole("link", { name: "Dive sites", exact: true }).click();
    await expect(page).toHaveURL(/\/shop\/blue-mantis\/dive-sites$/);
    // The new site states its version; the tailored v1 copy is untouched and still offered the update.
    await expect(existing).toHaveCount(1);
    await expect(imported).toHaveCount(1);
    await expect(updateReady).toBeVisible();
  });

  // Photos are uploaded from the staffer's device; there is no pasted URL for the server to fetch.
  test("the briefing takes photos as files, never as a pasted link", async ({ page }) => {
    await page.goto("/shop/blue-mantis/dive-sites/new");
    // Three file inputs (map still, route still, gallery) in the closed Photos row, and no URL box.
    await openSection(page, "photos");
    await expect(page.getByLabel("Map still")).toHaveAttribute("type", "file");
    await expect(page.getByLabel("Route still")).toHaveAttribute("type", "file");
    await expect(page.getByLabel(/Site photos/)).toHaveAttribute("type", "file");
    await expect(page.getByLabel(/image URL/i)).toHaveCount(0);
  });

  /**
   * **Two staffers with the same briefing open.** The form posts its whole page, so a second save
   * would revert every section to what the row held when that tab opened.
   */
  test("a shop writes what it wants to remember about running a site, and takes it back", async ({
    page,
  }) => {
    // The note is staff-only, rides the site list while recent, and never reaches a diver.
    await page.goto("/shop/blue-mantis/dive-sites");
    await page.getByRole("link", { name: "Molasses Reef", exact: true }).first().click();
    await page.getByRole("heading", { level: 1, name: "Molasses Reef" }).waitFor();
    const site = new URL(page.url()).pathname;

    const note = page.getByLabel("What to remember about running this site");
    // Typed only once React owns the form: an edit mid-hydration can lose its first letter.
    await expect(page.locator("form[data-hydrated]")).toHaveCount(1);
    await openSection(page, "planning");
    await expect(note).toHaveValue("");
    await note.fill(MOORING_NOTE);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // Wait for the save's own redirect: the heading and the field read the same before the save as
    // after, so neither synchronizes with the action.
    await page.waitForURL(/[?&]notice=saved/);
    // Read off the box inside its closed row: reopening it would spend the budget on an animation.
    const storedNote = () => section(page, "planning").locator('textarea[name="planningNote"]');
    await expect(storedNote()).toHaveValue(MOORING_NOTE);

    await page.goto("/shop/blue-mantis/dive-sites");
    await page.getByRole("heading", { level: 1, name: "Dive sites" }).waitFor();
    await expect(page.getByText(MOORING_NOTE)).toBeVisible();

    // Read as the response body: the note must not ride the payload either.
    const publicPage = await page.request.get("/s/blue-mantis");
    expect(publicPage.ok()).toBe(true);
    expect(await publicPage.text()).not.toContain("The mooring ball moved south");

    // The library is still on screen (the public check was a request), so its link is the way back.
    await page.getByRole("link", { name: "Molasses Reef", exact: true }).first().click();
    await page.waitForURL((url) => url.pathname === site);
    await page.getByRole("heading", { level: 1, name: "Molasses Reef" }).waitFor();
    const cleared = page.getByLabel("What to remember about running this site");
    await expect(page.locator("form[data-hydrated]")).toHaveCount(1);
    await openSection(page, "planning");
    await cleared.fill("");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // Same reason, and worse: the field is empty before the save too.
    await page.waitForURL(/[?&]notice=saved/);
    await expect(storedNote()).toHaveValue("");
    // Read as a request, like the public page above.
    const library = await page.request.get("/shop/blue-mantis/dive-sites");
    expect(library.ok()).toBe(true);
    const libraryHtml = await library.text();
    expect(libraryHtml).toContain("Dive sites");
    expect(libraryHtml).not.toContain("The mooring ball moved south");
  });

  test("a second tab's save is refused rather than reverting the first", async ({
    page,
    context,
  }) => {
    const siteName = `Two Tabs Reef ${e2eNow().getTime()}`;
    const first = page;
    await first.goto("/shop/blue-mantis/dive-sites/new");
    await first.getByLabel("Name").fill(siteName);
    await first.getByRole("button", { name: "Save", exact: true }).click();
    await expect(first.getByRole("heading", { name: siteName })).toBeVisible();
    const url = first.url();

    // Both tabs load the briefing before either saves.
    const second = makeActivitySafe(await context.newPage());
    await second.goto(url);
    const secondNote = second.getByLabel("What makes this site special?");
    await expect(secondNote).toBeVisible();

    await first.getByLabel("What makes this site special?").fill("Written by the first tab");
    await first.getByRole("button", { name: "Save", exact: true }).click();
    await expect(first.getByText("Dive site saved")).toBeVisible();

    await secondNote.fill("Written by the second tab");
    await second.getByRole("button", { name: "Save", exact: true }).click();

    await expect(second.getByText(/Somebody else changed this briefing/)).toBeVisible();
    // **And what they typed is still in the box**: redirecting would re-render from the database and
    // lose it.
    await expect(secondNote).toHaveValue("Written by the second tab");

    await first.reload();
    await expect(first.getByLabel("What makes this site special?")).toHaveValue(
      "Written by the first tab",
    );
  });
});

test("the dive-site catalog is staff-only", async ({ page }) => {
  // The catalog's only gate is `requireStaffSession()`; signed out, it sends a visitor to sign in.
  await page.goto("/shop/blue-mantis/dive-sites?view=catalog");
  await expect(page).toHaveURL(/\/sign-in/);
});

/**
 * **The shop picks the faces, DiveDay writes the words, and the reader's language decides which
 * words** (ADR 20260813-marine-life-is-diveday-copy): the row stores a slug, so one saved guide reads
 * in English for one visitor and Spanish for the next.
 */
test("the day's field guide reads in the shop's own picks, in English", async ({ page }) => {
  await page.goto("/s/blue-mantis");
  await page
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Molasses & French" })
    .getByRole("link", { name: "Two-Tank Reef — Molasses & French" })
    .click();
  // Three picks lead as tiles and the rest are behind one door, so the whole guide is read from inside it.
  await page.getByRole("heading", { name: "The rest of the briefing" }).click();
  await expect(page.getByRole("heading", { name: "Look for" })).toBeVisible();
  await expect(page.getByText("Stoplight parrotfish").first()).toBeVisible();
  await expect(page.getByText("Grooved brain coral").first()).toBeVisible();
});

test("the same saved field guide reads in Spanish for a Spanish-speaking diver", async ({
  page,
}) => {
  // Same site, different reader: the choice is a cookie (`LOCALE_COOKIE`), set directly.
  await page.goto("/s/blue-mantis");
  await page.context().addCookies([{ name: "diveday_locale", value: "es-ES", url: page.url() }]);
  await page.reload();
  await page
    .locator("li")
    .filter({ hasText: "Two-Tank Reef — Molasses & French" })
    .getByRole("link", { name: "Two-Tank Reef — Molasses & French" })
    .click();
  await page.getByRole("heading", { name: "El resto del briefing" }).click();
  await expect(page.getByRole("heading", { name: "Busca" })).toBeVisible();
  await expect(page.getByText("Loro semáforo").first()).toBeVisible();
  await expect(page.getByText("Coral cerebro surcado").first()).toBeVisible();
  await expect(page.getByText("Stoplight parrotfish")).toHaveCount(0);
});

// Signed in through the worker's cached owner session, not the form, to save the test's budget.
test.describe("an owner's own library", () => {
  signedInAsOwner();

  test("a shop writes its own landmarks and picks its own field guide", async ({ page }) => {
    await page.goto("/shop/blue-mantis/dive-sites");
    // Pickles Reef is the seeded site with an empty field guide, like a real shop's new site.
    await page
      .getByRole("link", { name: /Pickles Reef/ })
      .first()
      .click();
    await page.waitForURL(/\/dive-sites\/[0-9a-f-]{36}/);

    // The card is a preview, not a form: its words are DiveDay's, resolved for each reader. The shop
    // chooses which faces and in what order.
    const guide = section(page, "field-guide");
    await openSection(page, "field-guide");
    await page.getByLabel("Find a species").fill("Hogfish");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(guide.getByText("Pez perro")).toHaveCount(0);
    await expect(guide.getByText("Hogfish")).toBeVisible();
    await expect(guide.getByText("Reef fish")).toBeVisible();
    await expect(guide.getByRole("textbox", { name: "Category" })).toHaveCount(0);

    // A species DiveDay has no words for is refused rather than added blank; the ask lands in
    // `marine_life_requests`.
    await page.getByLabel("Find a species").fill("Pygmy seahorse");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(guide.getByText(/Not in DiveDay’s catalog/)).toBeVisible();
    await page.getByRole("button", { name: "Tell DiveDay about it" }).click();
    await expect(guide.getByText(/we have noted Pygmy seahorse/)).toBeVisible();

    // Pickles Reef ships with two landmarks, so the new one is `.last()`, here and after the save.
    await openSection(page, "landmarks");
    await page.getByRole("button", { name: "Add a landmark" }).click();
    const landmarks = section(page, "landmarks");
    await landmarks.getByRole("textbox", { name: "Landmark" }).last().fill("The barrel casks");
    await landmarks
      .getByRole("textbox", { name: "What to say about it" })
      .last()
      .fill("Cement that hardened in its barrels and outlasted the ship.");
    await landmarks.getByLabel("What kind").last().selectOption("reefHistory");

    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("Dive site saved")).toBeVisible();

    // Round-trips: the species and landmark come back, and the refused one never landed.
    await openSection(page, "field-guide");
    await expect(guide.getByText("Hogfish")).toBeVisible();
    await expect(guide.getByText(/Pygmy seahorse/)).toHaveCount(0);
    await openSection(page, "landmarks");
    await expect(landmarks.getByRole("textbox", { name: "Landmark" }).last()).toHaveValue(
      "The barrel casks",
    );
    await expect(landmarks.getByLabel("What kind").last()).toHaveValue("reefHistory");
  });

  test("a template can be read in full before it is imported", async ({ page }) => {
    // The catalog is reached through the door at the library ledger's tail (ADR 20260827-the-shops-shelves).
    await page.goto("/shop/blue-mantis/dive-sites");
    await waitForCatalogControl(page);
    await page.getByRole("link", { name: "DiveDay catalog", exact: true }).click();
    await expect(page).toHaveURL(/\/dive-sites\?view=catalog$/);
    // This template carries a cert gate and a field guide. Its row is the preview door; in the narrow
    // column the link's midpoint falls inside the Import button, so click the title end.
    await page.getByRole("link", { name: "Eagle Wreck", exact: true }).click({
      position: { x: 24, y: 20 },
    });
    await page.waitForURL(/template=eagle-wreck/);

    await expect(page.getByRole("heading", { name: "Eagle Wreck", level: 1 })).toBeVisible();
    await expect(page.getByText("Advanced Open Water")).toBeVisible();
    await expect(page.getByText("Wheelhouse and mast")).toBeVisible();
    await expect(page.getByRole("img", { name: "Goliath grouper" })).toBeVisible();

    await page.getByRole("button", { name: "Import to my library" }).click();
    await page.waitForURL(/\/dive-sites\/[0-9a-f-]{36}/);
    // The field guide came with it.
    await openSection(page, "field-guide");
    await expect(
      page.locator('fieldset:has-text("Field guide")').getByText("Goliath grouper"),
    ).toBeVisible();

    // The site is now a row in the shop's own ledger, under the template's difficulty.
    await page.getByRole("main").getByRole("link", { name: "Dive sites", exact: true }).click();
    await expect(page).toHaveURL(/\/dive-sites$/);
    const row = page.getByRole("link", { name: "Eagle Wreck", exact: true });
    await expect(row).toHaveCount(1);
    await expect(page.getByRole("heading", { level: 2, name: "Advanced" })).toBeVisible();
    // Above the Open Water floor, so the row says so (`SiteLibraryLedger.test.tsx` pins the rest).
    await expect(page.getByText(/Advanced Open Water/).first()).toBeVisible();
  });
});

/**
 * **The implausible-station advisory, and the box that answers it.** The fixture answers Carysfort
 * Reef for every station id, so only a remote site can be far from it: a fact seeds the Flower Garden
 * Banks point, not blue-mantis, so the demo list carries no standing warning. Each leg goes through
 * the real writer: warning, tick, save, gone; change the id, save, back.
 */
test.describe("a site whose station is nowhere near it", () => {
  signedInAsOwner();

  test("warns about the distance, stops once the shop says it meant it, and asks again when the id changes", async ({
    page,
    request,
  }) => {
    // Two saves, each its own navigation and settled result.
    test.setTimeout(30_000);
    const seeded = await seedFacts(request, ["troublePanels", "farStation"]);
    const { farStation } = seeded as {
      farStation?: { siteId: string; name: string; slug: string };
    };
    if (!farStation) throw new Error("the fact seeded no far-station site");
    const siteUrl = `/shop/blue-mantis/dive-sites/${farStation.siteId}`;
    const edit = page
      .locator("form")
      .filter({ has: page.locator('input[name="expectedVersion"]') })
      .filter({ visible: true });
    const version = edit.locator('input[name="expectedVersion"]');
    const saveSite = async () => {
      const before = await version.inputValue();
      const save = edit.getByRole("button", { name: "Save", exact: true });
      await Promise.all([
        page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            new URL(response.url()).pathname === siteUrl &&
            Boolean(response.request().headers()["next-action"]) &&
            response.headers()["x-action-redirect"]?.includes("notice=saved") === true,
        ),
        save.click(),
      ]);
      await expect(save).toBeEnabled();
      // The previous toast can still be visible: open Forecast only on the new saved generation.
      await expect(version).not.toHaveValue(before);
    };
    const stationWarning = page.getByText(/so the turn it predicts can reach this water/);
    const stationChoice = page.getByRole("checkbox", {
      name: "This is the right station for this site",
    });

    await page.goto(siteUrl);
    await expect(edit).toHaveAttribute("data-hydrated", "true");
    await openSection(page, "forecast");
    await expect(page.getByLabel("NOAA tide station")).toHaveValue("8771450");
    await expect(stationWarning).toBeVisible();

    // The id is unchanged, so the answer is about the pairing the row already holds.
    await stationChoice.check();
    await saveSite();
    await page.getByText("Dive site saved").waitFor();
    await openSection(page, "forecast");

    // Gone, and the box stays, ticked, so the shop can take the answer back.
    await expect(stationWarning).toHaveCount(0);
    await expect(stationChoice).toBeChecked();

    // A different station is a different pairing, so the question is put again. The last toast leaves
    // first, or it satisfies the wait below before the refresh closes the section.
    await expect(page.getByText("Dive site saved")).toHaveCount(0);
    await page.getByLabel("NOAA tide station").fill("8723583");
    await saveSite();
    await page.getByText("Dive site saved").waitFor();
    await openSection(page, "forecast");
    await expect(stationWarning).toBeVisible();
    await expect(stationChoice).not.toBeChecked();
  });
});

/** Read an exported `dive_sites.csv` back into the library, on a shop of its own: the reset does not restore the library. */
test("staff read a dive_sites.csv back into the library", async ({ page, privateShop }) => {
  const copy = staffTranslator("en-US");
  await page.goto(`/shop/${privateShop.slug}/settings/import?what=dive-sites`);
  await expect(
    page
      .getByRole("navigation", { name: "What to import" })
      .getByRole("link", { name: "Dive sites" }),
  ).toHaveAttribute("aria-current", "page");

  // A subset of the bundle's columns: only `name` is required, and a missing column blanks nothing.
  await page.locator('input[type="file"]').setInputFiles({
    name: "dive_sites.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "name,location_name,description,difficulty_level,requires_nitrox\n" +
        '"Lantern Wall","Outer Bank","A wall that starts at eighteen meters.",advanced,true\n',
    ),
  });
  await page.getByRole("button", { name: copy("gear.import.existing.review") }).click();
  await page.getByRole("button", { name: `${copy("gear.import.existing.submit")} (1)` }).click();
  await expect(page.getByText(copy("gear.import.existing.result"))).toBeVisible();
  await expect(
    page.getByText(copy("gear.import.existing.created"), { exact: true }).locator(".."),
  ).toContainText("1");

  // A new upload clears the previous result and requires its own review.

  // The field guide travels in a second file and joins on the sites file's id; a species DiveDay no
  // longer lists is counted, never stored.
  const siteId = "3f0b6a2e-9c41-4d7e-8f15-2a6c9b1d4e70";
  await page.locator('input[type="file"]').setInputFiles([
    {
      name: "dive_sites.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(`id,name\n${siteId},"Seahorse Garden"\n`),
    },
    {
      name: "dive_site_creatures.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(
        `dive_site_id,position,catalog_slug\n${siteId},0,green-moray\n${siteId},1,kraken\n`,
      ),
    },
  ]);
  await page.getByRole("button", { name: copy("gear.import.existing.review") }).click();
  await page.getByRole("button", { name: `${copy("gear.import.existing.submit")} (2)` }).click();
  await expect(page.getByText(copy("gear.import.existing.result"))).toBeVisible();
  await expect(
    page.getByText(copy("gear.import.existing.guides"), { exact: true }).locator(".."),
  ).toContainText("1");
  await expect(
    page.getByRole("link", { name: copy("gear.import.existing.correction") }),
  ).toBeVisible();

  // A file with a column the export never wrote is refused whole: reading it would lose a fact.
  await page.locator('input[type="file"]').setInputFiles({
    name: "dive_sites.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("name,house_reef_rating\nSomewhere Else,5\n"),
  });
  await expect(
    page.getByRole("button", { name: copy("gear.import.existing.review") }),
  ).toBeDisabled();
  await expect(page.getByText(copy("gear.import.existing.mappingRequired"))).toBeVisible();
  await page.goto(`/shop/${privateShop.slug}/dive-sites`);
  await expect(page.getByText("Lantern Wall", { exact: true })).toBeVisible();
  await expect(page.getByText("Somewhere Else")).toHaveCount(0);
});

test("map labels keep saved site text literal and details navigation works", async ({
  page,
  privateShop,
}) => {
  const name = "Z Reef <img src=x onerror=alert(1)>";
  const subtitle = "<b onmouseover=alert(2)>Bank</b>";
  await page.goto(`/shop/${privateShop.slug}/dive-sites/new`);
  await page.getByLabel("Name").fill(name);
  await page.getByRole("textbox", { name: "Location" }).fill(subtitle);
  // Kept apart from the seeded Keys cluster; clustered text is covered in SiteMap.test.
  await openSection(page, "forecast");
  await page.getByLabel("Latitude").fill("25.30");
  await page.getByLabel("Longitude").fill("-80.00");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.waitForURL(/\/dive-sites\/[0-9a-f-]{36}/);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  const detailsUrl = page.url();

  await page.goto(`/shop/${privateShop.slug}/dive-sites`);
  const marker = page.locator(".leaflet-site-marker").getByRole("button", { name, exact: true });
  await expect(marker).toBeVisible();
  const popup = page.locator(".leaflet-popup-content");
  // Check the shop before another site's popup auto-pan moves the viewport.
  const shopMarker = page.locator('.leaflet-shop-marker [role="img"]').first();
  await expect(shopMarker).toHaveAccessibleName(/\S/);
  await shopMarker.focus();
  await expect(page.locator(".leaflet-shop-tooltip")).toBeVisible();
  await shopMarker.click();
  await expect(popup).toHaveCount(0);
  await marker.focus();
  await marker.press("Enter");
  await expect(marker).toHaveClass(/ring-4/);
  await expect(popup).toHaveCount(1);
  await expect(popup.getByText(name, { exact: true })).toBeVisible();
  await expect(popup.getByText(subtitle, { exact: true })).toHaveCount(0);
  await expect(popup.locator("img, b, [onerror], [onmouseover]")).toHaveCount(0);
  await page.getByRole("button", { name: "Close popup" }).click();
  await expect(popup).toHaveCount(0);
  await expect(marker).not.toHaveClass(/ring-4/);
  await marker.focus();
  await marker.press("Space");
  await expect(popup).toHaveCount(1);
  await popup
    .getByRole("link", { name: staffTranslator("en-US")("diveSites.map.openSite") })
    .click();
  await page.waitForURL(detailsUrl);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
});
