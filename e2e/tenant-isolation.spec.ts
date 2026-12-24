import { diverTranslator } from "../src/i18n/messages";
import { staffTranslator } from "../src/i18n/staff-messages";
import { expect, test } from "./fixtures";
import { signInAsOwner } from "./helpers";
import { mintOnboardFormPath } from "./setup-link";

const diver = diverTranslator("en-US");
const staff = staffTranslator("en-US");

/**
 * Cross-shop tenant isolation on `/shop/[shopSlug]/**`.
 *
 * The bug class this exists to catch is the one the shop layout used to have:
 * the shell resolves its shop from the **URL slug** (`getShopBySlug`) while
 * every staff page below it reads its rows from the **session**
 * (`session.user.shopId`). Nothing reconciled the two, so a staffer signed
 * into shop A who opened `/shop/shop-b/anything` got a page of A's data
 * wrapped in B's chrome — B's name, B's next-departure link, and B's
 * pending-work badge counts (reviews awaiting moderation, and blocked divers,
 * which include medical review). Those counts are another tenant's
 * operational data, and no page-level gate could ever catch them because the
 * layout is what reads them.
 *
 * The invariant now: staff chrome and counts are scoped to the session's own
 * shop, and a cross-tenant visit to a staff route is a 404 rather than a
 * two-shop mixture. The one deliberate exception is the public allowlist
 * (`isPublicShopRoute` — the schedule and the course pages), which anyone may
 * read, including staff of a different shop; that half is guarded here too,
 * because a fix that 404s everything would break every shop's public booking
 * page for anyone who happens to be signed in elsewhere.
 */

// Seeded Blue Mantis facts (src/db/seed/index.ts) that must not surface to another
// tenant: the shop's own name, and a diver on its roster.
const OTHER_SHOP_NAME = "Blue Mantis Divers";
const OTHER_SHOP_DIVER = "Priya Sharma";

// Every staff surface named in the route map that a second shop's owner could
// plausibly walk to by editing the slug in the address bar.
const STAFF_PATHS = [
  "",
  "/divers",
  "/settings/waivers",
  "/divers/waivers",
  "/orders",
  "/schedule/board",
  "/reviews",
  // The highest-value staff surfaces by data sensitivity: team roster and
  // export live under settings, reports aggregate revenue, staffing shows
  // who works when.
  "/settings",
  "/settings/team",
  "/settings/export",
  "/reports",
  "/promos",
  "/staffing",
  // The same week as a sheet for the noticeboard.
  "/staffing/print",
  "/dive-sites",
  // The paper day: one document holding every diver's emergency contact for
  // today, so a cross-tenant read of it is the whole roster at once.
  "/print",
];

// story: OWN-03
test("a second shop's owner reaches none of Blue Mantis's staff surfaces", async ({ page }) => {
  // Onboarding, then ~19 sequential navigations. Same aggregate-cost
  // reasoning as booking.spec.ts's chained flows: each step is fast, the sum
  // is past the 15s default.
  test.setTimeout(90_000);

  // Mint the second tenant through the real sign-up flow — it ends with us
  // signed in as that shop's owner, which is exactly the actor this spec is
  // about. The slug is unique per run because an onboarded shop is a real
  // shop (`isDemo: false` in src/app/onboard/actions.ts), so unlike a
  // minted demo it survives `/api/test/reset`'s `purgeMintedDemoShops`; the
  // worker's database is in-memory and per-run, so it costs nothing to leave
  // behind. Same approach as onboard.spec.ts.
  const unique = `tenant-iso-${Date.now()}`;
  await page.goto(await mintOnboardFormPath(page));
  await page.locator('input[name="shopName"]').filter({ visible: true }).fill("Tenant Iso E2E");
  await page.locator('input[name="shopSlug"]').filter({ visible: true }).fill(unique);
  await page.locator('input[name="ownerName"]').filter({ visible: true }).fill("Rina Vasquez");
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
  // Staff chrome does render — for their *own* shop. Without this the 404s
  // below could just as well mean "this account is not staff anywhere": the
  // section nav is chrome that only a shop's own staff ever see.
  await expect(
    page.getByRole("navigation", { name: staff("shared.shopSections.navAriaLabel"), exact: true }),
  ).toBeVisible();

  // The public schedule stays public, for this signed-in outsider as much as
  // for an anonymous visitor. It lives at
  // /s/<slug> (ADR 20260803-public-shop-namespace). This is the regression
  // guard that fails first if the tenant check below is ever widened to
  // "any mismatched slug is a 404" — a 404 here would strand real divers.
  const scheduleResponse = await page.goto("/s/blue-mantis");
  expect(scheduleResponse?.status()).toBe(200);
  await expect(page).toHaveURL(/\/s\/blue-mantis$/);
  // The public schedule leads with dates; its authored identity remains below the board.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Schedule");
  await expect(
    page.getByRole("heading", { level: 2, name: diverTranslator("en-US")("schedule.aboutShop") }),
  ).toBeVisible();
  // …and they get the *visitor's* chrome on it: the shop's own public header,
  // never Blue Mantis's staff nav or its pending-work counts.
  await expect(page.getByRole("link", { name: OTHER_SHOP_NAME }).first()).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: staff("shared.shopSections.navAriaLabel"), exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Not ready" })).toHaveCount(0);

  // A real Blue Mantis trip id, read off that same public page — the strongest
  // form of the check, since a trip-scoped staff route is handed a genuinely
  // valid id belonging to the other shop and must still refuse.
  const tripHref = await page
    .locator('a[href^="/s/blue-mantis/trips/"]')
    .filter({ visible: true })
    .first()
    .getAttribute("href");
  // The card links straight at the booking form's `#book` anchor, so the id is
  // the last path segment, not the last URL segment.
  const tripId = tripHref?.split("#")[0]?.split("/").at(-1);
  expect(tripId).toMatch(/^[0-9a-f-]{36}$/i);

  for (const suffix of [...STAFF_PATHS, `/trips/${tripId}`, `/trips/${tripId}/manifest`]) {
    const path = `/shop/blue-mantis${suffix}`;
    await page.goto(path);
    // The rendered refusal, not the HTTP status: `cacheComponents` streams a
    // shell first, so a `notFound()` raised while the dynamic part of the
    // route renders arrives after the 200 is already on the wire. The
    // not-found *page* is what the person actually gets, and it is what a
    // regression here would replace with a two-shop mixture. The second
    // argument to `expect` names the path in the failure message, since every
    // iteration of this loop asserts the same thing.
    await expect(
      page.getByRole("heading", { name: staff("shared.notFound.heading") }),
      path,
    ).toBeVisible();
    // Nothing of the other tenant leaks onto it: not the shop's identity
    // (which the staff header would have shown), not its pending-work nav, and
    // not a single row of its roster.
    await expect(page.getByText(OTHER_SHOP_NAME), path).toHaveCount(0);
    await expect(page.getByText(OTHER_SHOP_DIVER), path).toHaveCount(0);
    await expect(
      page.getByRole("navigation", {
        name: staff("shared.shopSections.navAriaLabel"),
        exact: true,
      }),
      path,
    ).toHaveCount(0);
    // The one door is the reader's own day, off their session, never the
    // shop the URL claimed (UX audit 2026-10-07, item 13).
    await expect(
      page.getByRole("link", { name: staff("shared.notFound.backToToday") }),
      path,
    ).toHaveAttribute("href", `/shop/${unique}`);
  }

  // A hand-supplied x-diveday-path claiming a public route must not soften
  // the refusal. Since the namespace split the staff shell doesn't read the
  // path header at all — the tenant check runs on the session and slug alone —
  // but the probe stays: it is the regression test that would catch any future
  // reader trusting a client-supplied copy of the header.
  const spoofed = await page.request.get("/shop/blue-mantis/divers", {
    headers: { "x-diveday-path": "/shop/blue-mantis/schedule" },
  });
  const spoofedBody = await spoofed.text();
  expect(spoofedBody).toContain("We couldn’t find that page");
  expect(spoofedBody).not.toContain(OTHER_SHOP_DIVER);

  // **The same probe on the shop home, which is the page most worth it.**
  // Every assertion above this line runs in a browser, so it is satisfied by a
  // refusal that arrives as a client-render instruction and swaps the page out.
  // A client that never runs JS — curl, a link-preview fetcher, a logging
  // proxy, "Save page as" — keeps whatever bytes were already streamed. Since
  // the staff shell became an App Shell (issue 1446) the static shell flushes
  // before any gate resolves, so the shell can no longer be the thing that
  // stops a page rendering into those bytes: each page's own refusal is, and
  // this asserts the home's. It is the one surface where the reader's *own*
  // shop is what renders, so the failure is not a cross-tenant read but a
  // slug that lies about whose console this is.
  const spoofedHome = await page.request.get("/shop/blue-mantis");
  const spoofedHomeBody = await spoofedHome.text();
  expect(spoofedHomeBody).toContain("We couldn’t find that page");
  // The home's own `<h1>` — the date it is showing — is rendered by the home's body and
  // by nothing else, whichever shop it is for, so its absence is the page
  // having been refused rather than merely covered. The refusal's own heading
  // is a sentence, which this shape does not match.
  expect(spoofedHomeBody).not.toMatch(/<h1[^>]*>[A-Z][a-z]+ \d{1,2}<\/h1>/);

  // Their own console is untouched by any of it.
  await page.goto(`/shop/${unique}/divers`);
  await expect(page.getByRole("heading", { level: 1, name: "Divers" })).toBeVisible();
  await expect(page.getByText(OTHER_SHOP_DIVER)).toHaveCount(0);
});

/**
 * The neighbouring failure to a cross-tenant read: a segment that names no row
 * at all. `/shop/<slug>/orders/nope` used to reach `eq(orders.id, "nope")`,
 * which Postgres refuses with `invalid input syntax for type uuid` — a 500,
 * an alarm page and a Sentry event, where the page's own `notFound()` belongs
 * two lines later. Twelve routes shared the shape until 2026-08-14.
 *
 * `scripts/check-uuid-segments.mjs` keeps every route guarded; this proves the
 * guard produces the *rendered* refusal rather than merely not throwing.
 */
test("a mistyped id in a staff path segment is a 404, never a 500", async ({ page }) => {
  test.setTimeout(60_000);
  await signInAsOwner(page);

  for (const path of [
    "/shop/blue-mantis/orders/nope",
    "/shop/blue-mantis/trips/nope",
    "/shop/blue-mantis/trips/nope/manifest",
    "/shop/blue-mantis/trips/nope/prep",
    "/shop/blue-mantis/trips/nope/log",
    "/shop/blue-mantis/divers/nope",
    "/shop/blue-mantis/dive-sites/nope",
    "/shop/blue-mantis/trips/nope?add=1",
    "/shop/blue-mantis/trips/nope?blowout=1",
  ]) {
    const response = await page.goto(path);
    expect(response?.status(), path).toBeLessThan(500);
    await expect(
      page.getByRole("heading", { name: staff("shared.notFound.heading") }),
      path,
    ).toBeVisible();
    // A staffer's miss goes back to their day, never to the sales site.
    await expect(
      page.getByRole("link", { name: staff("shared.notFound.backToToday") }),
      path,
    ).toHaveAttribute("href", "/shop/blue-mantis");
  }
});

/**
 * The public half, and the reason this mattered enough to sweep: `/s/<slug>/trips/[id]`
 * needs no session, so before the guard an anonymous visitor could turn a shop's
 * diver-facing booking page into a 500 by editing the address bar.
 */
test("a mistyped trip id on a shop's public page is a 404 for an anonymous visitor", async ({
  page,
}) => {
  const response = await page.goto("/s/blue-mantis/trips/nope");
  // Was `toBeLessThan(500)`, which this route passed while answering 200 with
  // a not-found page in the body — the soft 404 the whole namespace had until
  // the refusal moved above the streaming boundary (ADR
  // 20260912-the-public-namespace-refuses-at-the-edge). A test written to rule
  // out a 500 should say which status it wanted, or it rules out nothing else.
  expect(response?.status()).toBe(404);
  // The *shop's* refusal, not DiveDay's app-wide one: a `notFound()` in this
  // namespace renders inside the shop's chrome and offers its schedule (issue
  // #765).
  await expect(page.getByRole("heading", { name: diver("notFound.shop.heading") })).toBeVisible();
});
