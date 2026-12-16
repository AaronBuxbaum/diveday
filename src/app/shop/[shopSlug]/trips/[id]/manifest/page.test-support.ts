import type { ReactElement } from "react";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import type { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { TripManifestPageBody } from "./page-body";

export type Context = ReturnType<typeof fileScopedShopContext>;
export type Props = Record<string, unknown> & { children?: unknown };
export type Element = ReactElement<Props>;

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
  return TripManifestPageBody({
    surface,
    params: { shopSlug: surface.shop.slug, id: tripId },
    searchParams,
  });
}

export function everyElement(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyElement(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as Element;
    found.push(element);
    for (const value of Object.values(element.props ?? {})) everyElement(value, found);
  }
  return found;
}

export function elementsOf(node: unknown, type: unknown): Element[] {
  return everyElement(node).filter((element) => element.type === type);
}

export function expand(node: unknown, through: ReadonlySet<unknown>): unknown {
  if (node === null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((child) => expand(child, through));
  if (!("type" in node && "props" in node)) return node;
  const element = node as Element;
  if (through.has(element.type)) {
    const drawn = (element.type as (props: Props) => unknown)(element.props);
    return expand(drawn, through);
  }
  const props = Object.fromEntries(
    Object.entries(element.props ?? {}).map(([key, value]) => [key, expand(value, through)]),
  );
  return { ...element, props };
}
