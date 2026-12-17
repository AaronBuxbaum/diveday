import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getDb } from "@/db/client";
import { commitCounterPaymentHold } from "@/db/money/counter-payment-hold";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import { isCrossSiteHeaders } from "@/features/platform/same-origin";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { shopPath } from "@/lib/platform/staff-notices";

const body = z.object({ heldId: z.uuid() });

/** **The order page left inside a counter payment's hold** (dde-a F2). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ shopSlug: string; id: string }> },
) {
  if (isCrossSiteHeaders(request.headers)) return new Response(null, { status: 403 });
  const { shopSlug } = await params;
  const session = await requireStaffSession();
  const db = await getDb();
  const shop = await getShopById(db, session.user.shopId);
  if (!shop || shop.slug !== shopSlug) return new Response(null, { status: 404 });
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
}
