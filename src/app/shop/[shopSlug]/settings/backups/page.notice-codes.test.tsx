import { Children, isValidElement, type ReactNode } from "react";
import { expect, it, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();
vi.mock("@/db/client", async (original) => ({
  ...(await original<typeof import("@/db/client")>()),
  getDb: vi.fn(),
}));
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn<() => Promise<DiveDaySession | null>>() }));
vi.mock("next/headers", () => nextHeadersStub());
const { getDb } = await import("@/db/client");
const authModule = (await import("@/db/accounts/auth")) as unknown as {
  auth: ReturnType<typeof vi.fn<() => Promise<DiveDaySession | null>>>;
};
const Page = (await import("./page")).default;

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

// A staffer opens /shop/<slug>/settings/backups?notice=constructor (a mistyped
// or crafted link). The code is no notice the page knows, so the page must read
// it as no notice at all, as it does `?notice=nonsense` — not as a banner.
it.each(["constructor", "toString", "hasOwnProperty"])(
  "?notice=%s renders no banner, like any unknown code",
  async (notice) => {
    const db = ctx.db;
    const shop = await getShopBySlug(db, "blue-mantis");
    if (!shop) throw new Error("demo shop missing");
    const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    vi.mocked(getDb).mockResolvedValue(db);
    authModule.auth.mockResolvedValue({
      user: {
        personId,
        shopId: shop.id,
        shopSlug: shop.slug,
        name: "Dana Reyes",
        email: SEEDED_OWNER_EMAIL,
        roles: ["owner"],
      },
    });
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
