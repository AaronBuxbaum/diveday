import { staffShopRoute } from "@/features/platform/staff-shop-route";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * **`/shop`, the installed app's `start_url`** (src/app/manifest.ts): a staffer lands on their own
 * shop, anyone else on sign-in.
 */
export const GET = staffShopRoute<Record<never, never>>({
  shopFrom: "session",
  run: async ({ shop }) =>
    // A relative `Location` keeps the redirect on the host the visitor used.
    new Response(null, {
      status: 307,
      headers: { Location: shopPath(shop.slug), "Cache-Control": "private, no-store" },
    }),
});
