import { asc, eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { shops, workOrders } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { anElement } from "@/test/element-of";
import { NotFound } from "@/test/harness";
import { otherShop } from "@/test/other-shop";
import {
  redirectedTo,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import { SheetDocument } from "../../../../print/_components/SheetDocument";
import { ShopSheet } from "../../../../print/_components/ShopSheet";
import { ClaimTag } from "./_components/ClaimTag";
import { ClaimTagPageBody } from "./page-body";

const ctx = fileScopedShopContext();

type Props = Record<string, unknown> & { children?: unknown };
type Element = ReactElement<Props>;

function everyElement(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyElement(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = anElement(node);
    found.push(element);
    for (const value of Object.values(element.props ?? {})) everyElement(value, found);
  }
  return found;
}

async function liveWorkOrder() {
  const [order] = await ctx.db
    .select({ id: workOrders.id })
    .from(workOrders)
    .where(eq(workOrders.shopId, ctx.shop.id))
    .orderBy(asc(workOrders.number), asc(workOrders.id))
    .limit(1);
  if (!order) throw new Error("the seed has no work order");
  await ctx.db.update(workOrders).set({ deletedAt: null }).where(eq(workOrders.id, order.id));
  await ctx.db.update(shops).set({ workOrdersEnabled: true }).where(eq(shops.id, ctx.shop.id));
  return order.id;
}

async function tagFor(workOrderId: string, shopId = ctx.shop.id) {
  const shop = await getShopById(ctx.db, shopId);
  if (!shop) throw new Error("demo shop missing");
  const owner = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  return ClaimTagPageBody({
    surface: {
      db: ctx.db,
      shop,
      clock: shopClock(shop),
      session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
    },
    params: { shopSlug: shop.slug, workOrderId },
    searchParams: {},
  });
}

describe("the claim tag page", () => {
  it("is a sheet of the shop's paper with the way back to its ticket, and no fork", async () => {
    const workOrderId = await liveWorkOrder();
    const document = anElement(await tagFor(workOrderId));
    expect(document.type).toBe(SheetDocument);
    expect(document.props.backHref).toBe(`/shop/${ctx.shop.slug}/gear/work-orders/${workOrderId}`);
    expect(everyElement(document).map((element) => element.type)).toEqual([
      SheetDocument,
      ShopSheet,
      ClaimTag,
    ]);
    const classes = everyElement(document).map((element) => String(element.props.className ?? ""));
    expect(classes.filter((name) => name.includes("print:"))).toEqual([]);
  });

  it("keeps its gates: switched off, another shop's, and deleted tickets print nothing", async () => {
    const workOrderId = await liveWorkOrder();
    expect(everyElement(await tagFor(workOrderId)).length).toBeGreaterThan(0);

    await ctx.db.update(shops).set({ workOrdersEnabled: false }).where(eq(shops.id, ctx.shop.id));
    expect(await redirectedTo(() => tagFor(workOrderId))).toBe(`/shop/${ctx.shop.slug}/gear`);
    await ctx.db.update(shops).set({ workOrdersEnabled: true }).where(eq(shops.id, ctx.shop.id));

    await expect(tagFor(crypto.randomUUID())).rejects.toBeInstanceOf(NotFound);
    const other = await otherShop(ctx.db);
    await ctx.db.update(shops).set({ workOrdersEnabled: true }).where(eq(shops.id, other.shop.id));
    await expect(tagFor(workOrderId, other.shop.id)).rejects.toBeInstanceOf(NotFound);
    expect(everyElement(await tagFor(workOrderId)).length).toBeGreaterThan(0);
    await ctx.db
      .update(workOrders)
      .set({ deletedAt: nowDate() })
      .where(eq(workOrders.id, workOrderId));
    await expect(tagFor(workOrderId)).rejects.toBeInstanceOf(NotFound);
  });
});
