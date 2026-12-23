// source-read-ok: there when the rule was set
import { describe, expect, it } from "vitest";
import { routeSource } from "@/test/route-source";

/**
 * **Which inputs the public trip page consults, pinned as rules.** Its layout is the visual suite's
 * to photograph; what stays here is the capability gate on `?booking=`, the known-diver handoff and
 * the projection the client gets.
 */

// Public and embedded routes both render this shared server composition.
const SOURCE = component("TripDetail.tsx");
/** The page's one wave of reads, lifted beside it so the route stays a renderer. */
const READS_SOURCE = component("_lib/page-reads.ts");

/**
 * The source of a file the page composes, read by name: under the route's `_components/`, or under
 * `src/components/`.
 */
function component(file: string): string {
  return routeSource(import.meta.dirname, file);
}

describe("the trip page's gates", () => {
  it("suppresses the requirement sentence for a course session", () => {
    // A course states its own admission rule on its own page, and its itinerary's gate is
    // deliberately not a booking gate — repeating the site's demand here would read as a bar on the
    // very students the course exists to create.
    expect(SOURCE).toContain("const combinedRequirement = trip.course ? null : unionRequirements(");
  });

  it("leaves the embed contract exactly where it was", () => {
    // The frame drops the chrome and the back link, the `confirm` capability is the whole gate on
    // `?booking=`, and no structured data is emitted in the frame (the embed points its canonical
    // at this page).
    expect(SOURCE).toContain("isEmbed = false,");
    expect(routeSource(import.meta.dirname, "../../embed/trip/[id]/page.tsx")).toContain(
      "<TripDetailPage params={params} searchParams={searchParams} isEmbed />",
    );
    expect(SOURCE).not.toMatch(/^\s+embed,$/m);
    expect(SOURCE).toContain("const structuredData = isEmbed\n    ? null");
    expect(READS_SOURCE).toContain(
      'isEmbed && bookingToken\n      ? verifyBookingCapability(db, { token: bookingToken, purpose: "confirm" }).then(',
    );
    // The booking is read only off a capability that verified, and nowhere else.
    expect(SOURCE).not.toContain("getBookingForTrip(");
    expect(READS_SOURCE.split("getBookingForTrip(").length - 1).toBe(1);
    expect(READS_SOURCE).toMatch(
      /\(capability\) =>\s*capability\s*\? getBookingForTrip\(db, \{ shopId: shop\.id, tripId, bookingId: capability\.bookingId \}\)\s*: null,/,
    );
    expect(READS_SOURCE).toContain(
      "isEmbed || !shop.reviewsEnabled ? null : getShopReviewAggregate(db, shop.id)",
    );
  });
});

/**
 * **The door remembers who opened it, and nobody else** (ADR 20260906-before-you-ask, decision 3).
 */
/**
 * **One crew line on both diver doors** (r4-4 reviews: security N2, dive-domain N5): the page a
 * diver booked from and their own /ready say the same thing about a crew member who is away,
 * "Instructor · to be confirmed", so neither names a person the other hides.
 */
describe("the crew a diver is told about", () => {
  it("is read with the away mark, as /ready reads it", () => {
    expect(READS_SOURCE).toContain("diverCrewWithAway(db, shop.id, found, shop.timezone)");
    expect(READS_SOURCE).not.toContain("tripPublicCrew(");
  });
});

describe("the known diver's facts", () => {
  const SECTIONS = component("BookSpotSection.tsx");

  it("are read only through the handoff, and never on an embed", () => {
    const read = READS_SOURCE.indexOf("readKnownDiver(db, {");
    expect(read).toBeGreaterThan(-1);
    const guard = READS_SOURCE.lastIndexOf("handoffToken && !isEmbed", read);
    expect(guard).toBeGreaterThan(-1);
    // One read, and one guard directly above it.
    expect(SOURCE).not.toContain("readKnownDiver(");
    expect(READS_SOURCE.split("readKnownDiver(").length - 1).toBe(1);
    expect(read - guard).toBeLessThan(120);
  });

  it("render as a panel only when the read answered", () => {
    // `knownDiverPanelFor` answers null for no diver (known-diver-lines.test.ts);
    // `panelDiver` is the handoff's diver, else the signed-in diver's own record.
    expect(SOURCE).toContain("const knownDiverPanel = knownDiverPanelFor(panelDiver, t, {");
    expect(SECTIONS).toContain("{knownDiver ? (\n          <KnownDiverPanel");
  });

  it("never come from an email typed into the form", () => {
    // The cold-email path is an action that returns nothing and a form that
    // hears nothing back — the page consults no search param but the handoff.
    expect(READS_SOURCE).not.toMatch(/readKnownDiver\([^)]*email/);
    expect(SECTIONS).toContain(
      "onLeadEmailSettled={knownDiver || tripRef.embed ? undefined : offerHandoff}",
    );
  });
});

/** **The booking form gets the departure's three public facts, not its row**. */
describe("the trip the booking form is handed", () => {
  const SECTIONS = component("BookSpotSection.tsx") + component("TripFullSection.tsx");

  it("is projected at both client doors, never the raw row", () => {
    expect(SOURCE).toContain("trip: bookingFormTrip(trip),");
    expect(SOURCE).toMatch(
      /<TripFullSection\s+shopSlug=\{shopSlug\}\s+trip=\{bookingFormTrip\(trip\)\}/,
    );
    // Neither door takes the row itself.
    expect(SOURCE).not.toContain("context={{\n                    trip,\n");
    expect(SOURCE).not.toContain(
      "<TripFullSection\n                  shopSlug={shopSlug}\n                  trip={trip}",
    );
  });

  it("is typed as the projection on the client side", () => {
    expect(SECTIONS).toContain('"use client"');
    expect(SECTIONS).not.toMatch(/\btrip: Trip;/);
    expect(SECTIONS.split("trip: BookingFormTrip;").length - 1).toBe(2);
  });
});
