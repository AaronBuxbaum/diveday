import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { shops } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo } from "@/test/staff-session";

/**
 * **No dead ends**: a direct URL to a staff page whose Features switch is off lands somewhere
 * sensible with no error, and nothing the page held is deleted.
 */
const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";

type Page = (props: {
  params: Promise<Record<string, string>>;
  searchParams: Promise<Record<string, string>>;
}) => Promise<unknown>;

type Column = keyof typeof shops.$inferInsert;

/** Signs the owner in with these switches' columns off, and opens the page. */
async function openSwitchedOff(
  off: Column | readonly Column[],
  load: () => Promise<{ default: unknown }>,
  params: Record<string, string> = {},
) {
  const db: AppDb = ctx.db;
  const shop = await getShopBySlug(db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  const columns: readonly Column[] = typeof off === "string" ? [off] : off;
  const set = (on: boolean) => Object.fromEntries(columns.map((column) => [column, on]));
  await db.update(shops).set(set(false)).where(eq(shops.id, shop.id));
  const owner = (await listShopStaff(db, shop.id)).find((staff) => staff.roles.includes("owner"));
  if (!owner) throw new Error("the seed has no owner");
  await signInAsPerson(owner.personId, { claims: { roles: owner.roles } });
  const page = (await load()).default as Page;
  try {
    return await redirectedTo(() =>
      page({
        params: Promise.resolve({ shopSlug: shop.slug, ...params }),
        searchParams: Promise.resolve({}),
      }),
    );
  } finally {
    await db.update(shops).set(set(true)).where(eq(shops.id, shop.id));
  }
}

const SOME_ID = "00000000-0000-4000-8000-000000000000";

describe("a switched-off staff page", () => {
  it("computer dives land on the diver's file", async () => {
    const to = await openSwitchedOff(
      "computerDivesEnabled",
      () => import("./divers/[personId]/computer-dives/page"),
      { personId: SOME_ID },
    );
    expect(to).toBe(`/shop/blue-mantis/divers/${SOME_ID}`);
  });

  it("Lost and found lands on the schedule", async () => {
    expect(await openSwitchedOff("lostFoundEnabled", () => import("./lost-found/page"))).toBe(
      "/shop/blue-mantis/schedule/board",
    );
  });

  it.each([
    ["the bench", () => import("./gear/work-orders/page"), {}],
    ["a ticket", () => import("./gear/work-orders/[workOrderId]/page"), { workOrderId: SOME_ID }],
    [
      "a claim tag",
      () => import("./gear/work-orders/[workOrderId]/tag/page"),
      { workOrderId: SOME_ID },
    ],
  ])("gear servicing: %s lands on the gear register", async (_name, load, params) => {
    expect(await openSwitchedOff("workOrdersEnabled", load, params)).toBe("/shop/blue-mantis/gear");
  });

  it("the counter card lands on Settings while counter sign-up is off", async () => {
    expect(
      await openSwitchedOff("selfRegistrationEnabled", () => import("./print/counter-card/page")),
    ).toBe("/shop/blue-mantis/settings");
  });

  it("Discounts lands on Orders once codes, deals and packages are all off", async () => {
    expect(
      await openSwitchedOff(
        ["promoCodesEnabled", "lastMinuteListEnabled", "divePackagesEnabled"],
        () => import("./promos/page"),
      ),
    ).toBe("/shop/blue-mantis/orders");
  });
});
