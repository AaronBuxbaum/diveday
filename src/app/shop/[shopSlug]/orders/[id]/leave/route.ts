import { revalidatePath } from "next/cache";
import { z } from "zod";
import { commitCounterPaymentHold } from "@/db/money/counter-payment-hold";
import { isCrossSiteHeaders } from "@/features/platform/same-origin";
import { staffShopRoute } from "@/features/platform/staff-shop-route";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { shopPath } from "@/lib/platform/staff-notices";

const body = z.object({ heldId: z.uuid() });

/** **The order page left inside a counter payment's hold**. */
export const POST = staffShopRoute<{ shopSlug: string; id: string }>({
  before: (request) =>
    isCrossSiteHeaders(request.headers) ? new Response(null, { status: 403 }) : undefined,
  run: async ({ request, db, shop }) => {
    const parsed = body.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return new Response(null, { status: 400 });
    const left = await commitCounterPaymentHold(db, {
      shopId: shop.id,
      heldId: parsed.data.heldId,
    });
    if (left.status === "done") {
      revalidatePath(shopPath(shop.slug, "orders", left.orderId));
      revalidatePath(shopPath(shop.slug, "orders"));
      if (left.outcome.outcome.ok) dispatchIntegrationsAfterResponse();
    }
    return new Response(null, { status: 204 });
  },
});
