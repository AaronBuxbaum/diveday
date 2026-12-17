import { eq } from "drizzle-orm";
import { Children, isValidElement, type ReactNode } from "react";
import { expect, it } from "vitest";
import { shopBackupDeliveries } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";
import Page from "./page";

function text(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) => {
      if (typeof child === "string" || typeof child === "number") return String(child);
      return isValidElement<{ children?: ReactNode }>(child) ? text(child.props.children) : "";
    })
    .join(" ");
}

it.each(["test-delivered", "disconnected"])(
  "a forged %s query cannot claim successful delivery or removal",
  async (notice) => {
    const db = ctx.db;
    const shop = await getShopBySlug(db, "blue-mantis");
    if (!shop) throw new Error("demo shop missing");
    const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    await db.delete(shopBackupDeliveries).where(eq(shopBackupDeliveries.shopId, shop.id));
    await signInAsPerson(personId, { claims: { roles: ["owner"] } });
    const page = await Page({
      params: Promise.resolve({ shopSlug: shop.slug }),
      searchParams: Promise.resolve({ notice }),
    });
    expect(text(page)).not.toContain("Test delivery landed");
    expect(text(page)).not.toContain("Backup destination removed");
  },
);
