import { describe, expect, it } from "vitest";
import { FEATURE_PAGE_SLUGS } from "@/lib/public-site/feature-pages";
import { publicRouteShape } from "./public-route-shape";

const SHOP = "blue-mantis";
const TRIP_ID = "11111111-2222-4333-8444-555555555555";

describe("publicRouteShape", () => {
  it("has no opinion about anything outside the public namespace", () => {
    expect(publicRouteShape("/")).toBeNull();
    expect(publicRouteShape("/s")).toBeNull();
    expect(publicRouteShape("/shop/blue-mantis")).toBeNull();
    expect(publicRouteShape("/shop/blue-mantis/trips/nope")).toBeNull();
    expect(publicRouteShape("/api/cron/retention")).toBeNull();
    expect(publicRouteShape("/waivers/some-token")).toBeNull();
  });

  it("reads the storefront itself, with or without a trailing slash", () => {
    const shape = { kind: "shop", shopSlug: SHOP };
    expect(publicRouteShape(`/s/${SHOP}`)).toEqual(shape);
    expect(publicRouteShape(`/s/${SHOP}/`)).toEqual(shape);
  });

  it("folds every shop-only child onto the one shop lookup", () => {
    for (const child of ["courses", "reviews", "register", "packages", "availability.json"]) {
      expect(publicRouteShape(`/s/${SHOP}/${child}`)).toEqual({ kind: "shop", shopSlug: SHOP });
    }
  });

  it("reads a course page, and does not second-guess the slug's shape", () => {
    expect(publicRouteShape(`/s/${SHOP}/courses/open-water`)).toEqual({
      kind: "course",
      shopSlug: SHOP,
      courseSlug: "open-water",
    });
    // A charset check that drifted from the minting rule would 404 a course that renders.
    expect(publicRouteShape(`/s/${SHOP}/courses/Open_Water--2`)).toEqual({
      kind: "course",
      shopSlug: SHOP,
      courseSlug: "Open_Water--2",
    });
  });

  it("reads a course's medical questions off the course they belong to (issue 4329)", () => {
    expect(publicRouteShape(`/s/${SHOP}/courses/open-water/medical-questions`)).toEqual({
      kind: "course",
      shopSlug: SHOP,
      courseSlug: "open-water",
    });
  });

  it("reads a dive site, and calls a segment that could never have been minted malformed", () => {
    expect(publicRouteShape(`/s/${SHOP}/sites/molasses-reef`)).toEqual({
      kind: "site",
      shopSlug: SHOP,
      siteSlug: "molasses-reef",
    });
    // `parseDiveSiteSlug` is the page's own check.
    expect(publicRouteShape(`/s/${SHOP}/sites/Molasses%20Reef`)).toEqual({
      kind: "malformed",
      shopSlug: SHOP,
    });
  });

  it("reads a departure and each of its children off the same id", () => {
    const shape = { kind: "trip", shopSlug: SHOP, tripId: TRIP_ID };
    expect(publicRouteShape(`/s/${SHOP}/trips/${TRIP_ID}`)).toEqual(shape);
    expect(publicRouteShape(`/s/${SHOP}/trips/${TRIP_ID}/calendar`)).toEqual(shape);
    expect(publicRouteShape(`/s/${SHOP}/trips/${TRIP_ID}/arrival-card`)).toEqual(shape);
  });

  it("calls an id that is not a uuid malformed rather than putting it in a query", () => {
    // The page's own reason (`uuidParam`): Postgres raises on a malformed uuid
    // literal, so this is a 404 and never a 500.
    expect(publicRouteShape(`/s/${SHOP}/trips/nope`)).toEqual({
      kind: "malformed",
      shopSlug: SHOP,
    });
    expect(publicRouteShape(`/s/${SHOP}/trips/nope/calendar`)).toEqual({
      kind: "malformed",
      shopSlug: SHOP,
    });
  });

  it("knows the widget catalog is a closed list", () => {
    expect(publicRouteShape(`/s/${SHOP}/embed/grid`)).toEqual({ kind: "shop", shopSlug: SHOP });
    expect(publicRouteShape(`/s/${SHOP}/embed/departure`)).toEqual({
      kind: "shop",
      shopSlug: SHOP,
    });
    // The reviews widget folds to the shop, like the archive it quotes from.
    expect(publicRouteShape(`/s/${SHOP}/embed/reviews`)).toEqual({
      kind: "shop",
      shopSlug: SHOP,
    });
    expect(publicRouteShape(`/s/${SHOP}/embed/nope`)).toEqual({
      kind: "malformed",
      shopSlug: SHOP,
    });
  });

  it("judges the framed calendar as the shop and the framed trip page as the departure", () => {
    expect(publicRouteShape(`/s/${SHOP}/embed/calendar`)).toEqual({ kind: "shop", shopSlug: SHOP });
    expect(publicRouteShape(`/s/${SHOP}/embed/trip/${TRIP_ID}`)).toEqual({
      kind: "trip",
      shopSlug: SHOP,
      tripId: TRIP_ID,
    });
    // A junk id is malformed here, as it is on the trip page.
    expect(publicRouteShape(`/s/${SHOP}/embed/trip/nope`)).toEqual({
      kind: "malformed",
      shopSlug: SHOP,
    });
  });

  it("calls the segments the deleted ?embed=1 rewrite used to land on malformed", () => {
    const malformed = { kind: "malformed", shopSlug: SHOP };
    expect(publicRouteShape(`/s/${SHOP}/embed/schedule`)).toEqual(malformed);
    expect(publicRouteShape(`/s/${SHOP}/trips/${TRIP_ID}/embed`)).toEqual(malformed);
  });

  it("frames a path under a shop that names no route as that shop's refusal", () => {
    // Next's own 404 comes from the root boundary, which knows no shop; this buys the shop's frame.
    const unrouted = { kind: "malformed", shopSlug: SHOP };
    for (const path of [
      "anything-wrong",
      "embed",
      "trips",
      "sites",
      "courses/open-water/extra",
      "sites/molasses-reef/extra",
      `trips/${TRIP_ID}/nope`,
      `trips/${TRIP_ID}/ready`,
      "a/b/c/d",
    ]) {
      expect(publicRouteShape(`/s/${SHOP}/${path}`), path).toEqual(unrouted);
    }
  });

  it("leaves the link-preview images alone, because they are routes", () => {
    expect(publicRouteShape(`/s/${SHOP}/opengraph-image`)).toBeNull();
    expect(publicRouteShape(`/s/${SHOP}/opengraph-image-1a2b3c`)).toBeNull();
    expect(publicRouteShape(`/s/${SHOP}/trips/${TRIP_ID}/opengraph-image`)).toBeNull();
    expect(publicRouteShape(`/s/${SHOP}/conditions/opengraph-image`)).toBeNull();
    expect(publicRouteShape(`/s/${SHOP}/conditions/opengraph-image-1a2b3c`)).toBeNull();
    // Only the conditions page carries its own card at this depth.
    expect(publicRouteShape(`/s/${SHOP}/reviews/opengraph-image`)).toEqual({
      kind: "malformed",
      shopSlug: SHOP,
    });
  });

  it("asks about the shop the page would have rendered, not the bytes in the URL", () => {
    // Next hands a page its params decoded; `nextUrl.pathname` is not.
    expect(publicRouteShape("/s/blue%2Dmantis")).toEqual({ kind: "shop", shopSlug: SHOP });
  });

  it("declines to refuse a pathname it cannot decode", () => {
    expect(publicRouteShape("/s/%E0%A4%A")).toBeNull();
  });

  it("does not hold a shop slug to a charset the page never applies", () => {
    // `onboardSchema` accepts `[a-z0-9-]+`, doubled and edge hyphens included; the row decides.
    for (const slug of ["blue--mantis", "-reef", "reef-"]) {
      expect(publicRouteShape(`/s/${slug}`)).toEqual({ kind: "shop", shopSlug: slug });
    }
  });

  it("refuses an incumbent with no guide, and has no opinion about one that has a page", () => {
    expect(publicRouteShape("/switching/checkfront")).toEqual({ kind: "absent" });
    // `getMigrationGuide` is the page's own check.
    for (const slug of ["eve", "diveshop360", "smartwaiver", "fareharbor", "rezdy"]) {
      expect(publicRouteShape(`/switching/${slug}`), slug).toBeNull();
    }
    // The spreadsheet guide is a static route, not in `MIGRATION_GUIDE_SLUGS`.
    expect(publicRouteShape("/switching")).toBeNull();
    expect(publicRouteShape("/switching/spreadsheet")).toBeNull();
    expect(publicRouteShape("/switching/alongside")).toBeNull();
  });

  it("refuses a feature page that does not exist, and has no opinion about one that does", () => {
    // `getFeaturePage` is the page's own check.
    expect(publicRouteShape("/product/kiosk")).toEqual({ kind: "absent" });
    expect(publicRouteShape("/product/Waivers")).toEqual({ kind: "absent" });
    for (const slug of FEATURE_PAGE_SLUGS) {
      expect(publicRouteShape(`/product/${slug}`), slug).toBeNull();
    }
    expect(publicRouteShape("/product")).toBeNull();
    expect(publicRouteShape("/product/waivers/extra")).toBeNull();
  });

  it("refuses a feature slug that only an object's prototype would answer", () => {
    // The registry is a `Map`; a plain-object index would let `/product/constructor` through.
    for (const slug of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(publicRouteShape(`/product/${slug}`), slug).toEqual({ kind: "absent" });
    }
  });

  it("judges a feature slug after decoding it, as the page does", () => {
    // Split before decoding, so an escaped slash cannot smuggle a second segment.
    expect(publicRouteShape("/product/w%61ivers")).toBeNull();
    expect(publicRouteShape("/product/waivers%2Fx")).toEqual({ kind: "absent" });
  });

  it("has no opinion about anything below the guides", () => {
    // A deeper path names no route; Next answers it with a real 404.
    expect(publicRouteShape("/switching/eve/extra")).toBeNull();
  });

  it("names the shop on a malformed shape too, so the refusal keeps its frame", () => {
    // The proxy frames a refusal with the slug the lookup actually used.
    expect(publicRouteShape("/s/blue--mantis/trips/nope")).toEqual({
      kind: "malformed",
      shopSlug: "blue--mantis",
    });
    expect(publicRouteShape("/s/blue%2Dmantis/sites/Molasses%20Reef")).toEqual({
      kind: "malformed",
      shopSlug: "blue-mantis",
    });
  });
});
