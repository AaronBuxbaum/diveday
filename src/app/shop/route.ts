import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * **`/shop`, the installed app's `start_url`** (src/app/manifest.ts): a staffer lands on their own
 * shop, anyone else on sign-in.
 */
export async function GET() {
  const session = await requireStaffSession();
  const shop = await getShopById(await getDb(), session.user.shopId);
  // The session's shop row is gone: there is no shop to open, the same answer
  // `requireShopSurface` gives.
  if (!shop) notFound();
  // A relative `Location` keeps the redirect on the host the visitor used.
  return new Response(null, {
    status: 307,
    headers: { Location: shopPath(shop.slug), "Cache-Control": "private, no-store" },
  });
}
