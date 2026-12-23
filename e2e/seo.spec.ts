import type { APIRequestContext } from "@playwright/test";
import { DEMO_SHOP_SLUG } from "../src/db/demo/demo-shop";
import { FEATURE_PAGE_SLUGS, featurePagePath } from "../src/lib/public-site/feature-pages";
import { text } from "../src/test/narrow";
import { expect, READ_ONLY, test } from "./fixtures";

/** A page's HTML as served, after the stream has finished. */
async function servedHtml(request: APIRequestContext, path: string): Promise<string> {
  const response = await request.get(path);
  expect(response.status(), path).toBe(200);
  return response.text();
}

/** Every `<meta property="…">` value of one property in served HTML, in order. */
function metaContents(html: string, property: string): string[] {
  const out: string[] = [];
  for (const tag of html.match(/<meta\b[^>]*>/g) ?? []) {
    if (!tag.includes(`property="${property}"`)) continue;
    const content = tag.match(/\bcontent="([^"]*)"/)?.[1];
    if (content !== undefined) out.push(content.replaceAll("&amp;", "&"));
  }
  return out;
}

/** Every JSON-LD block in served HTML, parsed. */
function jsonLd(html: string): Array<Record<string, unknown>> {
  return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(
    (match) => JSON.parse(match[1]),
  );
}

// Event/Review structured data is covered in reviews.spec.ts; this file asserts canonical/JSON-LD presence.

test("robots.txt disallows every token-route prefix and points at the sitemap", {
  tag: READ_ONLY,
}, async ({ request }) => {
  const response = await request.get("/robots.txt");
  expect(response.ok()).toBe(true);
  const body = await response.text();
  for (const prefix of [
    "/api/",
    "/waivers/",
    "/ready/",
    "/recap/",
    "/offline-manifest",
    "/verify/",
    "/reset-password/",
    "/invite/",
    "/calendar/",
    "/unsubscribe/",
  ]) {
    expect(body).toContain(`Disallow: ${prefix}`);
  }
  expect(body).toMatch(/^Sitemap: .*\/sitemap\.xml$/m);
  expect(body).toMatch(/^# Agents: .*\/llms\.txt$/m);
});

// The opt-out 404 is asserted in `settings-findability.spec.ts`, where a private shop flips the switch.
test("llms.txt tells an agent where the schedule, availability and booking page are", {
  tag: READ_ONLY,
}, async ({ request }) => {
  const response = await request.get("/llms.txt");
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toMatch(/^text\/plain/);
  const body = await response.text();
  expect(body.startsWith("# DiveDay")).toBe(true);
  expect(body).toContain("/s/<shop-slug>/availability.json");
  expect(body).toContain("/s/<shop-slug>/trips/<trip-id>");
  expect(body).toMatch(/Bookings happen on this page and only here/);
  expect(body).not.toContain(`/s/${DEMO_SHOP_SLUG}`);
});

test("a shop's availability.json carries only what an agent needs to find a seat and hand off", {
  tag: READ_ONLY,
}, async ({ request }) => {
  const response = await request.get(`/s/${DEMO_SHOP_SLUG}/availability.json`);
  expect(response.ok()).toBe(true);
  expect(response.headers()["content-type"]).toMatch(/^application\/json/);
  expect(response.headers()["cache-control"]).toContain("max-age=");
  expect(response.headers()["x-robots-tag"]).toBe("noindex");
  const body = await response.json();
  expect(body.schema).toBe("diveday/availability/v1");
  expect(body.shop.slug).toBe(DEMO_SHOP_SLUG);
  expect(
    body.departures.length,
    "the frozen-clock seed has open seats inside two weeks",
  ).toBeGreaterThan(0);
  for (const departure of body.departures) {
    expect(departure.seats_open).toBeGreaterThan(0);
    expect(departure.starts_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/);
    expect(departure.booking_url).toMatch(
      new RegExp(`/s/${DEMO_SHOP_SLUG}/trips/${departure.id}$`),
    );
    expect(Object.keys(departure).sort()).toEqual(
      [
        "booking_url",
        "certification",
        "ends_at",
        "id",
        "price",
        "seats_open",
        "sites",
        "starts_at",
        "time_zone",
        "title",
      ].sort(),
    );
  }
  const text = JSON.stringify(body);
  for (const name of ["Adaeze", "Nwosu", "@"]) expect(text).not.toContain(name);
});

test("the schedule page's JSON-LD points at the availability document", { tag: READ_ONLY }, async ({
  request,
}) => {
  const graphs = jsonLd(await servedHtml(request, `/s/${DEMO_SHOP_SLUG}`));
  const schedule = graphs.find((graph) => graph.subjectOf);
  expect(schedule?.subjectOf).toMatchObject({
    "@type": "DataFeed",
    encodingFormat: "application/json",
  });
  expect(schedule?.subjectOf).toHaveProperty(
    "url",
    expect.stringMatching(new RegExp(`/s/${DEMO_SHOP_SLUG}/availability\\.json$`)),
  );
});

// The sitemap excludes every `isDemo` shop (20260724-per-visitor-demo-shops) and the seed has no
// other, so the demo's absence proves the filter is live, not a no-op.
test("sitemap.xml lists the marketing pages, excludes the demo shop, and never leaks a token route", {
  tag: READ_ONLY,
}, async ({ request }) => {
  const response = await request.get("/sitemap.xml");
  expect(response.ok()).toBe(true);
  const body = await response.text();

  const originMatch = body.match(/<loc>([^<]*)<\/loc>/);
  expect(originMatch).not.toBeNull();
  const origin = originMatch?.[1] ?? "";
  expect(origin).toMatch(/^https?:\/\//);

  for (const path of [
    "/",
    "/product",
    ...FEATURE_PAGE_SLUGS.map(featurePagePath),
    "/pricing",
    "/about",
    "/switching",
  ]) {
    const url = path === "/" ? origin : `${origin}${path}`;
    expect(body, `sitemap.xml missing ${url}`).toContain(`<loc>${url}</loc>`);
  }

  expect(body).not.toContain(`/s/${DEMO_SHOP_SLUG}`);
  expect(body).not.toContain("/waivers/");
  expect(body).not.toContain(`${origin}/onboard`);
});

/**
 * A status assertion, not a heading one: the shell streams at 200, so a soft 404 renders the right
 * heading. The refusal is above the streaming boundary in `src/proxy.ts`
 * (20260912-the-public-namespace-refuses-at-the-edge). The 200s at the end stop "refuse every URL"
 * passing. `no-store` is a floor (Next's default already sets it); `src/proxy.public-namespace.test.ts`
 * goes red if the proxy's stamp is removed.
 */
test("an unknown URL under /s/** answers 404, not 200 with the not-found page", {
  tag: READ_ONLY,
}, async ({ request }) => {
  for (const path of [
    "/s/no-such-shop-here",
    "/s/no-such-shop-here/courses",
    // The one route stating a caching intent of its own; the edge refuses before the handler runs.
    "/s/no-such-shop-here/availability.json",
    `/s/${DEMO_SHOP_SLUG}/courses/nope-nope`,
    `/s/${DEMO_SHOP_SLUG}/sites/somebody-elses-ledge`,
    `/s/${DEMO_SHOP_SLUG}/trips/00000000-0000-4000-8000-000000000000`,
    // Segments no shop could have minted: refused on shape, before any query.
    `/s/${DEMO_SHOP_SLUG}/sites/Molasses%20Reef`,
    `/s/${DEMO_SHOP_SLUG}/trips/nope`,
  ]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(404);
    // A negative answer must never be pinned to a URL that later becomes real.
    expect(res.headers()["cache-control"], path).toContain("no-store");
  }

  // A complete response rather than a rewrite, and its segment is a closed list no row can turn real.
  expect((await request.get(`/s/${DEMO_SHOP_SLUG}/embed/nope`)).status()).toBe(404);

  for (const path of [
    `/s/${DEMO_SHOP_SLUG}`,
    `/s/${DEMO_SHOP_SLUG}/courses/discover-scuba-diving`,
  ]) {
    expect((await request.get(path)).status(), path).toBe(200);
  }
});

test("the schedule page's canonical stays on the standalone URL in both standalone and embed views, and JSON-LD only renders standalone", {
  tag: READ_ONLY,
}, async ({ request }) => {
  const canonicalOf = (html: string) => html.match(/<link\b[^>]*rel="canonical"[^>]*>/)?.[0];
  const hrefOf = (tag: string | undefined) => tag?.match(/\bhref="([^"]*)"/)?.[1];
  const standalone = await servedHtml(request, `/s/${DEMO_SHOP_SLUG}`);
  const standaloneCanonical = hrefOf(canonicalOf(standalone));
  // The path shape only: the origin is publicAppUrl()'s, not the worker's loopback baseURL.
  expect(standaloneCanonical).toMatch(new RegExp(`/s/${DEMO_SHOP_SLUG}$`));
  expect(jsonLd(standalone).length).toBeGreaterThan(0);

  const embed = await servedHtml(request, `/s/${DEMO_SHOP_SLUG}/embed/calendar`);
  expect(hrefOf(canonicalOf(embed))).toBe(standaloneCanonical);
  expect(jsonLd(embed)).toHaveLength(0);
});

/**
 * The card is the `src/app/link-card/route.tsx` route, not a convention file (which Next would
 * attach to every page). Nothing generates the URL, so this walks the whole hop: tag, URL, bytes.
 */
test("the homepage carries a resolvable og:image", { tag: READ_ONLY }, async ({ request }) => {
  const [content] = metaContents(await servedHtml(request, "/"), "og:image");
  expect(content).toBeTruthy();
  expect(content).toMatch(/^https?:\/\//);
  expect(content, "the root layout and `/` both name the card route").toContain("/link-card");

  // Fetched relative: `metadataBase` is a reserved `.example` host no worker can reach (e2e/servers.ts).
  const card = await request.get("/link-card");
  expect(card.ok()).toBe(true);
  expect(card.headers()["content-type"]).toContain("image/png");
  // A severed stream can arrive as a 200 with an empty body (20260804-og-svg-rasterizer).
  expect((await card.body()).length).toBeGreaterThan(1000);
});

test("a page with no unfurl words of its own still inherits the card", {
  tag: READ_ONLY,
}, async ({ request }) => {
  const [content] = metaContents(await servedHtml(request, "/sign-in"), "og:image");
  expect(content).toContain("/link-card");
});

// A page-level `openGraph` block replaces the root layout's rather than merging, so each spreads `openGraphSite`.
test("every public page names the site in its unfurl, not just the ones with no words of their own", {
  tag: READ_ONLY,
}, async ({ request }) => {
  const schedule = await servedHtml(request, `/s/${DEMO_SHOP_SLUG}`);
  const tripHref = schedule.match(new RegExp(`href="(/s/${DEMO_SHOP_SLUG}/trips/[^"?#]+)`))?.[1];
  expect(tripHref, "no seeded departure to read a trip page from").toBeTruthy();

  for (const path of [
    "/",
    `/s/${DEMO_SHOP_SLUG}`,
    `/s/${DEMO_SHOP_SLUG}/courses`,
    text(tripHref),
    "/sign-in",
  ]) {
    const html = await servedHtml(request, path);
    expect(metaContents(html, "og:site_name")[0], `${path} og:site_name`).toBe("DiveDay");
    expect(metaContents(html, "og:type")[0], `${path} og:type`).toBe("website");
  }
});

test("the shop schedule page carries its own per-shop og:image", { tag: READ_ONLY }, async ({
  request,
}) => {
  const [content] = metaContents(await servedHtml(request, `/s/${DEMO_SHOP_SLUG}`), "og:image");
  expect(content).toBeTruthy();
  expect(content).toMatch(/^https?:\/\//);
  expect(content).toContain(`/s/${DEMO_SHOP_SLUG}/opengraph-image`);
});

test("a Spanish search result opens in Spanish and stays Spanish on the next page", async ({
  page,
}) => {
  await page.goto("/product?lang=es");
  await expect(page).toHaveTitle("Funciones de DiveDay para tu centro de buceo");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    /\/product\?lang=es$/,
  );
  await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute(
    "href",
    /\/product$/,
  );
  await page.goto("/about");
  await expect(page).toHaveTitle("Por qué existe DiveDay — DiveDay");
});
