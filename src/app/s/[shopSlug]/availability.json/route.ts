import { type NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { availabilityDocument, publicAvailabilityTrips } from "@/features/bookings/availability";
import { publicRoute } from "@/features/platform/public-route";
import { publicAppUrl } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";

/**
 * `/s/<shop>/availability.json` — the shop's open seats for a reader that is not a person; this
 * route decides only who may read it and for how long.
 *
 * A shop that opted out of search is 404 here, not an empty list (ADR
 * 20260813-search-listing-is-a-choice). The `!shop` branch stays live though the edge refuses
 * unknown shops (ADR 20260912-the-public-namespace-refuses-at-the-edge): the edge fails open on a
 * database throw, and a shop can be deleted between the two reads.
 */
export const GET = publicRoute({
  openBecause: "the open seats on the public schedule, for a reader that is not a person",
  run: async (request: NextRequest, { params }: { params: Promise<{ shopSlug: string }> }) => {
    const { shopSlug } = await params;
    const db = await getDb();
    const shop = await getShopBySlug(db, shopSlug);
    if (!shop || shop.searchListingOptOutAt) {
      return new NextResponse(null, { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const now = nowDate();
    const trips = await publicAvailabilityTrips(db, shop, now);
    const origin = publicAppUrl() ?? new URL(request.url).origin;
    return NextResponse.json(availabilityDocument(shop, trips, origin, now), {
      headers: {
        "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=300",
        "X-Robots-Tag": "noindex",
      },
    });
  },
});
