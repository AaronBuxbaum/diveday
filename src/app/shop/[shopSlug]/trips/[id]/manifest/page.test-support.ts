import { isValidElement } from "react";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import type { fileScopedShopContext } from "@/test/db";
import { callComponent } from "@/test/element-of";
import type { Props } from "@/test/server-tree";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { DeckDetails } from "./_components/DeckDetails";
import { DeckStatus } from "./_components/DeckStatus";
import { TripManifestPageBody } from "./page-body";

export type Context = ReturnType<typeof fileScopedShopContext>;

export async function ownerSurface(ctx: Context) {
  const shop = await getShopById(ctx.db, ctx.shop.id);
  if (!shop) throw new Error("demo shop missing");
  const owner = await seededStaffPersonId(ctx.db, shop.id, SEEDED_OWNER_EMAIL);
  return {
    db: ctx.db,
    shop,
    clock: shopClock(shop),
    session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
  };
}

export async function manifestPage(
  ctx: Context,
  tripId: string,
  searchParams: Record<string, string> = {},
) {
  const surface = await ownerSurface(ctx);
  const page = await TripManifestPageBody({
    surface,
    params: { shopSlug: surface.shop.slug, id: tripId },
    searchParams,
  });
  return expand(page, new Set([DeckStatus, DeckDetails]));
}

export function expand(node: unknown, through: ReadonlySet<unknown>): unknown {
  if (Array.isArray(node)) return node.map((child) => expand(child, through));
  if (!isValidElement<Props>(node)) return node;
  if (through.has(node.type)) return expand(callComponent(node), through);
  const props = Object.fromEntries(
    Object.entries(node.props).map(([key, value]) => [key, expand(value, through)]),
  );
  return { ...node, props };
}
