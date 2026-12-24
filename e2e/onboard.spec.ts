import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, test } from "./fixtures";
import { E2E_APP_HOST } from "./servers";
import { mintOnboardFormPath } from "./setup-link";

const diver = diverTranslator("en-US");

/** The origin the fleet advertises, as the shop-link hint prints it: no scheme. */
const STOREFRONT_HOST = new URL(E2E_APP_HOST).host;
const staffCopy = staffTranslator("en-US");

// A freshly onboarded shop is the real "empty shop" scenario the first-run
// checklist exists for — the seeded demo shop never reaches this state, so
// this spec drives the actual onboarding flow rather than relying on seed data.
test("a freshly onboarded shop sees a first-run checklist on Today, and a step checks off from real data", async ({
  page,
}) => {
  const unique = `first-run-${Date.now()}`;
  await page.goto(await mintOnboardFormPath(page));
  await page.locator('input[name="shopName"]').filter({ visible: true }).fill("First Run E2E");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
  // The one decision sign-up asks an owner to make is what their web address
  // will be, so the line under the box *is* that address, written as they type
  // (ADR 20260827-first-light, decision 1). Asserted before the submit,
  // because after it there is nothing left to have shown them. The address is
  // matched exactly, on its own element, so the assertion cannot be satisfied
  // by a paragraph that merely mentions the slug.
  const storefront = page.getByText(`${STOREFRONT_HOST}/s/${unique}`, { exact: true });
  await expect(storefront).toBeVisible();
  await expect(storefront.locator("xpath=..")).toHaveText(
    `Your schedule will live at ${STOREFRONT_HOST}/s/${unique}`,
  );
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Nour Haddad");
  await page
    .locator('input[name="ownerEmail"]')
    .filter({ visible: true })
    .fill(`${unique}@example.com`);
  await page
    .locator('input[name="ownerPassword"]')
    .filter({ visible: true })
    .fill("owner-pass-123");
  await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
  await expect(page).toHaveURL(new RegExp(`/shop/${unique}$`));

  // The setup ledger is the spine's leading group, under its own group label
  // (ADR 20260827-first-light, decision 6) — not a card standing where the
  // day's work would be.
  await expect(
    page.getByRole("heading", { name: staffCopy("shopHome.firstRun.groupLabel") }),
  ).toBeVisible();
  await expect(page.getByText(staffCopy("shopHome.firstRun.contactTitle"))).toBeVisible();
  await expect(page.getByText(staffCopy("shopHome.firstRun.siteTitle"))).toBeVisible();
  await expect(page.getByText(staffCopy("shopHome.firstRun.tripTitle"))).toBeVisible();
  await expect(page.getByText(staffCopy("shopHome.firstRun.scheduleTitle"))).toBeVisible();
  await expect(page.getByText("Connect payments", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("0 of 10 done")).toBeVisible();
  await expect(page.locator('[data-first-run-primary="true"]')).toHaveCount(1);
  await expect(page.locator('[data-first-run-primary="true"]')).toHaveText(
    staffCopy("shopHome.firstRun.contactAction"),
  );
  // A brand-new shop has completed none of the steps yet.
  await expect(
    page.getByText(staffCopy("shopHome.firstRun.doneBadge"), { exact: true }),
  ).toHaveCount(0);

  // Regression: the "No boats out today" card used to render here with its
  // heading and nothing else — an empty bordered box as the owner's first
  // screen. With the checklist on screen (which owns "schedule your first
  // trip"), the card sits out entirely.
  await expect(page.getByRole("heading", { name: "No boats out today" })).toHaveCount(0);

  // ...and neither does the queue's own empty state, which is written for the
  // shop that cleared its last blocker: "Every diver booked in the next week
  // has their waiver, certifications, and payment in order. Enjoy the surface
  // interval." This shop has no divers, and read that directly beneath the
  // step telling it to schedule its first trip (issue #711). The header
  // sentence went with it — "No boats out today" is a quiet Tuesday, not a
  // shop with no board.
  await expect(
    page.getByRole("heading", { name: staffCopy("today.todayQueue.emptyHeading") }),
  ).toHaveCount(0);
  await expect(page.getByText(/surface interval/i)).toHaveCount(0);
  await expect(page.getByText(/No boats out today/)).toHaveCount(0);

  // Complete the contact-details step for real, through the actual settings
  // form — not a flag the checklist sets itself — then confirm it reflects.
  // The checklist deep-links to the contact row's fragment, which opens the
  // row — the settings hub keeps its forms behind summary rows.
  await page.getByRole("link", { name: staffCopy("shopHome.firstRun.contactAction") }).click();
  await expect(page).toHaveURL(new RegExp(`/shop/${unique}/settings#contact$`));
  await page
    .getByLabel(staffCopy("settings.main.contact.emailLabel"))
    .fill("hello@firstrun.example.com");
  await page.getByRole("button", { name: staffCopy("settings.main.contact.submit") }).click();
  await expect(page.getByText(staffCopy("settings.main.notice.contactSaved"))).toBeVisible();

  await page.goto(`/shop/${unique}`);
  await expect(
    page.getByText(staffCopy("shopHome.firstRun.contactDone"), { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("1 of 10 done")).toBeVisible();
  await expect(page.locator('[data-first-run-primary="true"]')).toHaveCount(1);
  await expect(page.locator('[data-first-run-primary="true"]')).toHaveText(
    staffCopy("shopHome.firstRun.profileAction"),
  );
  await expect(page.getByText(staffCopy("shopHome.firstRun.siteTitle"))).toBeVisible();

  // Every open step that is not the next one is the row itself — its
  // destination named on the stretched link, no button (principle 10). The
  // site step points at the **library**, whose two-door empty state is where a
  // shop chooses between writing a site and copying a published one.
  await expect(
    page.getByRole("link", { name: staffCopy("shopHome.firstRun.siteAction") }),
  ).toHaveAttribute("href", `/shop/${unique}/dive-sites`);

  // The schedule-link step always offers the link, independent of "done" state.
  await expect(page.getByText(`/s/${unique}`).first()).toBeVisible();
  await expect(
    page.getByRole("button", { name: staffCopy("shopHome.firstRun.scheduleCopy") }),
  ).toBeVisible();

  // **The emergency reference is a step of its own** (fifth loop, item 3): a
  // new shop's is blank, and its door lands on the form that fills it.
  await expect(
    page.getByRole("link", { name: staffCopy("shopHome.firstRun.emergencyAction") }),
  ).toHaveAttribute("href", `/shop/${unique}/settings/emergency-reference`);

  // **Sign-up published DiveDay's sample release, and the shop is told so**
  // (third UX review, item 30). The checklist asks for it to be read before
  // the first departure lists, and the Waivers page says at rest that divers
  // are signing the sample, with the editor open on arrival.
  await page.getByRole("link", { name: staffCopy("shopHome.firstRun.releaseAction") }).click();
  await expect(page).toHaveURL(new RegExp(`/shop/${unique}/settings/waivers#release$`));
  await expect(
    page.getByText(staffCopy("waiversStaff.releaseDescription.sampleLive"), { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: staffCopy("waiversStaff.fieldLabel") }),
  ).toBeVisible();
});

// Sign-up used to offer sixteen hand-listed zones, so a shop in Raja Ampat,
// Bonaire, or the Maldives hit a hard stop at the last step of signing up —
// the field is required and their zone was not in it. The server never had
// that restriction (`onboardSchema` accepts any zone `isValidTimeZone`
// recognizes), so this drives the offering side: pick a zone that was never on
// the old list, and check the shop is really keeping time there.
test("a shop outside the curated dive regions can pick its own timezone", async ({ page }) => {
  const unique = `raja-ampat-${Date.now()}`;
  await page.goto(await mintOnboardFormPath(page));

  // Both tiers are on offer: the pinned dive-region shortcuts, and every other
  // zone the runtime knows.
  const timezone = page.locator('select[name="timezone"]').filter({ visible: true });
  // The fleet's browser zone is pinned to New York (playwright.config.ts), so
  // this is both the picker's default and what detection would land on — the
  // test below is the one that tells the two apart.
  await expect(timezone).toHaveValue("America/New_York");
  await expect(timezone.locator('optgroup[label="Caribbean & Mexico"]')).toBeAttached();
  await expect(timezone.locator('optgroup[label="All timezones"]')).toBeAttached();
  await timezone.selectOption("Asia/Jayapura");
  await expect(timezone).toHaveValue("Asia/Jayapura");

  await page.locator('input[name="shopName"]').filter({ visible: true }).fill("Raja Ampat E2E");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Sari Wibowo");
  await page
    .locator('input[name="ownerEmail"]')
    .filter({ visible: true })
    .fill(`${unique}@example.com`);
  await page
    .locator('input[name="ownerPassword"]')
    .filter({ visible: true })
    .fill("owner-pass-123");
  await page.getByRole("button", { name: diver("account.onboard.submit") }).click();

  // The zone was accepted (an invalid one bounces back to the form) and is
  // persisted on the new shop. First-run intentionally leads with its setup
  // surface instead of the time-of-day greeting, so verify the stored value
  // directly in the settings editor (the same value drives every later Today
  // greeting).
  await expect(page).toHaveURL(new RegExp(`/shop/${unique}$`));
  // The home's heading is the date now, so first-run's "Your shop is live." is the line under it rather than
  // the page's name.
  await expect(page.getByText(staffCopy("shopHome.firstRun.pageTitle"))).toBeVisible();
  await page.goto(`/shop/${unique}/settings#timezone`);
  await expect(page.locator('select[name="timezone"]')).toHaveValue("Asia/Jayapura");
});

/**
 * **The boat the form suggests does not cost the owner the checklist** (desk-ops-01, #5068).
 * Typing a boat at sign-up makes a real departure for tomorrow; it used to end first run on
 * the spot, so contact, profile, units and sites were never offered, and the departure went on
 * public sale with no price.
 */
test("a shop that typed a boat at sign-up still sees the checklist, and its departure is not on sale", async ({
  page,
}) => {
  const unique = `first-boat-${Date.now()}`;
  await page.goto(await mintOnboardFormPath(page));
  await page.locator('input[name="shopName"]').filter({ visible: true }).fill("First Boat E2E");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
  await page.locator('input[name="boat"]').filter({ visible: true }).fill("Sea Turtle");
  await page.locator('input[name="departure"]').filter({ visible: true }).fill("08:00");
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Nour Haddad");
  await page
    .locator('input[name="ownerEmail"]')
    .filter({ visible: true })
    .fill(`${unique}@example.com`);
  await page
    .locator('input[name="ownerPassword"]')
    .filter({ visible: true })
    .fill("owner-pass-123");
  await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
  await expect(page).toHaveURL(new RegExp(`/shop/${unique}$`));

  await expect(
    page.getByRole("heading", { name: staffCopy("shopHome.firstRun.groupLabel") }),
  ).toBeVisible();
  await expect(page.getByText(staffCopy("shopHome.firstRun.contactTitle"))).toBeVisible();
  await expect(page.getByText("Put Sea Turtle on sale")).toBeVisible();
  await expect(page.getByText(staffCopy("shopHome.firstRun.diversTitle"))).toBeVisible();
  await expect(page.getByText(staffCopy("shopHome.firstRun.teamTitle"))).toBeVisible();

  // Private until priced: the public schedule does not list it.
  await page.goto(`/s/${unique}`);
  await expect(page.getByRole("heading", { name: "Schedule" })).toBeVisible();
  await expect(page.locator(`a[href*="/s/${unique}/trips/"]`)).toHaveCount(0);
});

/**
 * Day one, a shop has nothing anywhere: every list it opens is empty. Those
 * empty states are the whole product at that moment, so each has to be a door
 * rather than a paragraph (docs/design/principles.md #4 — empty states teach).
 * Divers and Orders are the two checked here because they carry the two shapes
 * the rest follow: an action that opens a form already on the page, and a fork
 * on whether the shop can take money yet.
 */
test("a freshly onboarded shop finds a way forward on its empty Divers and Orders pages", async ({
  page,
}) => {
  test.setTimeout(30_000);
  const unique = `empty-doors-${Date.now()}`;
  await page.goto(await mintOnboardFormPath(page));
  await page.locator('input[name="shopName"]').filter({ visible: true }).fill("Empty Doors E2E");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Nour Haddad");
  await page
    .locator('input[name="ownerEmail"]')
    .filter({ visible: true })
    .fill(`${unique}@example.com`);
  await page
    .locator('input[name="ownerPassword"]')
    .filter({ visible: true })
    .fill("owner-pass-123");
  await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
  await expect(page).toHaveURL(new RegExp(`/shop/${unique}$`));

  // Divers: nobody on file. The roster's search is also the quick-add door;
  // typing a name and choosing Add diver creates the record and opens it.
  await page.goto(`/shop/${unique}/divers`);
  await expect(page.getByText(staffCopy("divers.list.noDiversOnFile"))).toBeVisible();
  await expect(
    page.getByRole("link", { name: staffCopy("divers.list.emptyImportAction") }),
  ).toHaveAttribute("href", `/shop/${unique}/settings/import`);
  await page
    .getByRole("searchbox", { name: staffCopy("divers.list.searchDiversLabel") })
    .fill("First Empty Diver");
  await page
    .getByRole("button", { name: staffCopy("divers.list.addDiverAction"), exact: true })
    .click();
  // `?edit=1` opens the one-shot disclosure and FlashParams removes it after
  // the detail page paints, so the settled URL may or may not retain it.
  await expect(page).toHaveURL(/\/divers\/[0-9a-f-]+(\?edit=1)?$/);
  await expect(page.getByRole("heading", { level: 1, name: "First Empty Diver" })).toBeVisible();
  await expect(page.getByLabel(staffCopy("divers.page.party.dob"))).toBeVisible();

  // Orders: no orders and no connected account. Connecting is a setup step,
  // so it is a card above the list rather than the page's standing primary
  // (UX audit item 20), and the empty state says only what is true.
  await page.goto(`/shop/${unique}/orders`);
  await expect(page.getByText(staffCopy("orders.index.emptyAll"), { exact: true })).toBeVisible();
  // One door, once: the header holds no primary without an account to send
  // an order from, and the empty state does not repeat the card's door
  // (docs/design/principles.md #8).
  const connect = page.getByRole("link", { name: "Connect payments" });
  await expect(connect).toHaveCount(1);
  await connect.click();
  await expect(page).toHaveURL(new RegExp(`/shop/${unique}/settings#stripe$`));
});

/**
 * Every date and time a shop reads on any DiveDay surface is rendered in
 * `shops.timezone`, and this picker opened on US Eastern for everyone — so a
 * shop that clicked past it read its own schedule in someone else's zone and
 * had no way to change it afterwards. The device already knows the answer.
 */
test.describe("a shop signing up from the Caribbean", () => {
  test.use({ timezoneId: "America/Cancun" });

  test("finds its own zone already picked, and can still change it", async ({ page }) => {
    await page.goto(await mintOnboardFormPath(page));
    const timezone = page.locator('select[name="timezone"]').filter({ visible: true });
    await expect(timezone).toHaveValue("America/Cancun");

    // Detection is a starting point, never a decision: the shop across the
    // channel still picks its own.
    await timezone.selectOption("America/Cayman");
    await expect(timezone).toHaveValue("America/Cayman");
  });

  /**
   * **The timezone had already answered two more questions.** A shop that said
   * `America/Cancun` was created pricing in dollars, and nothing on the setup
   * checklist mentioned it — so it could publish its page, take a booking and
   * run a boat before finding out, by which point the prices it typed are
   * stored as minor units of the wrong currency (issue #712).
   */
  test("is started on pesos, and asked to check before it prices anything", async ({ page }) => {
    test.setTimeout(60_000);
    const unique = "cozumel-units";
    await page.goto(await mintOnboardFormPath(page));
    await page.locator('input[name="shopName"]').filter({ visible: true }).fill("Cozumel Divers");
    await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
    await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Rosa Mendez");
    await page
      .locator('input[name="ownerEmail"]')
      .filter({ visible: true })
      .fill(`${unique}@example.com`);
    await page
      .locator('input[name="ownerPassword"]')
      .filter({ visible: true })
      .fill("pass-123-abc");
    await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
    await page.waitForURL(new RegExp(`/shop/${unique}$`));

    // The checklist names the guess rather than only inviting a look — a step
    // saying "check your units" without saying what they are makes a shop
    // navigate to find out whether it needs to.
    await expect(page.getByText(staffCopy("shopHome.firstRun.unitsTitle"))).toBeVisible();
    await expect(page.getByText(/MXN, meters and Celsius/)).toBeVisible();

    // ...and the shop row itself agrees, which is the assertion that the
    // derivation reached the database rather than only the checklist copy. The
    // Units row's own summary is where a shop reads it back.
    await page.goto(`/shop/${unique}/settings#units`);
    await expect(page.locator("summary").getByText(/Meters \(m\).*MXN/)).toBeVisible();
  });
});

/**
 * **A setup link opens one shop** (ADR 20261009-single-use-setup-links). The
 * founder's mail carries one link per request; once it has made a shop it is
 * spent, so a forwarded or leaked copy opens a page that says so and offers
 * the set-up form, never a second sign-up.
 */
test("a setup link opens the form once, and says it no longer works after", async ({ page }) => {
  const unique = `one-shop-${Date.now()}`;
  const link = await mintOnboardFormPath(page);
  await page.goto(link);
  await page.locator('input[name="shopName"]').filter({ visible: true }).fill("One Shop E2E");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Ines Costa");
  await page
    .locator('input[name="ownerEmail"]')
    .filter({ visible: true })
    .fill(`${unique}@example.com`);
  await page
    .locator('input[name="ownerPassword"]')
    .filter({ visible: true })
    .fill("owner-pass-123");
  await page.getByRole("button", { name: diver("account.onboard.submit") }).click();
  await expect(page).toHaveURL(new RegExp(`/shop/${unique}$`));

  await page.goto(link);
  await expect(page).toHaveURL(/\/get-set-up\?from=onboard-closed$/);
  await expect(page.locator('input[name="ownerPassword"]')).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: diverTranslator("en-US")("marketing.setUp.submit"),
      exact: true,
    }),
  ).toBeVisible();
});
