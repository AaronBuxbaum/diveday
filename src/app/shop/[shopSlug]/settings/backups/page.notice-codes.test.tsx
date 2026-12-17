import { Children, isValidElement, type ReactNode } from "react";
import { expect, it } from "vitest";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";
import Page from "./page";

function hasBanner(node: ReactNode): boolean {
  return Children.toArray(node).some((child) => {
    if (!isValidElement<{ children?: ReactNode; role?: string; className?: string }>(child))
      return false;
    if (
      child.type === "p" &&
      (child.props.role === "alert" || child.props.role === "status") &&
      String(child.props.className ?? "").includes("mb-6")
    )
      return true;
    return hasBanner(child.props.children);
  });
}

// A staffer opens /shop/<slug>/settings/backups?notice=constructor (a mistyped or crafted link).
it.each(["constructor", "toString", "hasOwnProperty"])(
  "?notice=%s renders no banner, like any unknown code",
  async (notice) => {
    const db = ctx.db;
    const shop = await getShopBySlug(db, "blue-mantis");
    if (!shop) throw new Error("demo shop missing");
    const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    await signInAsPerson(personId, { claims: { roles: ["owner"] } });
    const control = await Page({
      params: Promise.resolve({ shopSlug: shop.slug }),
      searchParams: Promise.resolve({ notice: "nonsense" }),
    });
    expect(hasBanner(control)).toBe(false);
    const page = await Page({
      params: Promise.resolve({ shopSlug: shop.slug }),
      searchParams: Promise.resolve({ notice }),
    });
    expect(hasBanner(page)).toBe(false);
  },
);
