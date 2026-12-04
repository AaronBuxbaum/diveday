import { type NextRequest, NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { openOwnTrip } from "@/features/accounts/diver-profile";
import { currentDiver } from "@/features/accounts/diver-sign-in";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { isUuid } from "@/lib/platform/uuid";
import { publicProfilePath, publicSignInPath } from "@/lib/public-site/public-routes";

/**
 * A My profile trip row: the signed-in diver's own trip-prep page, or the
 * recap of a day already dived (`openOwnTrip`). Signed out, the sign-in page;
 * a seat that is not theirs, back to the profile.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ shopSlug: string; bookingId: string }> },
) {
  const { shopSlug, bookingId } = await params;
  const shop = await shopBySlugCached(shopSlug);
  if (!shop) return new NextResponse("Not found", { status: 404 });
  const to = (path: string) => NextResponse.redirect(new URL(path, request.url), 303);
  const db = await getDb();
  const diver = await currentDiver(db, shop.id);
  if (!diver) return to(publicSignInPath(shop.slug));
  const path = isUuid(bookingId)
    ? await openOwnTrip(db, { shopId: shop.id, personId: diver.personId, bookingId })
    : null;
  return to(path ?? publicProfilePath(shop.slug));
}
