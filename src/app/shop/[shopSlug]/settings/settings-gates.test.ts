import { describe, expect, it, vi } from "vitest";
import type { ShopSurfaceOptions } from "@/features/accounts/session";
import { fileScopedShopContext } from "@/test/db";
import {
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

class AskedTheSurface extends Error {
  constructor(readonly options: ShopSurfaceOptions | undefined) {
    super("asked the surface");
  }
}

vi.mock("@/features/accounts/session", () => ({
  requireShopSurface: vi.fn(async (_slug: string, options?: ShopSurfaceOptions) => {
    throw new AskedTheSurface(options);
  }),
  requireStaffSession: vi.fn(),
}));

const PAGES = import.meta.glob<{ default: (props: unknown) => Promise<unknown> }>("./**/page.tsx");

function paramsFor(page: string) {
  const segments = [...page.matchAll(/\[(\w+)\]/g)].map((match) => match[1] as string);
  return Object.fromEntries([
    ["shopSlug", ctx.shop.slug],
    ...segments.map((name) => [name, crypto.randomUUID()]),
  ]);
}

async function gateOf(page: string): Promise<ShopSurfaceOptions | undefined> {
  const load = PAGES[page];
  if (!load) throw new Error(`no page ${page}`);
  const { default: Page } = await load();
  try {
    await Page({ params: Promise.resolve(paramsFor(page)), searchParams: Promise.resolve({}) });
  } catch (error) {
    if (error instanceof AskedTheSurface) return error.options;
    throw error;
  }
  throw new Error(`${page} rendered without asking the shop surface`);
}

describe("every settings page names its own gate", () => {
  it("finds the hub and every sub-page", () => {
    const pages = Object.keys(PAGES);
    expect(pages).toContain("./page.tsx");
    expect(pages).toContain("./billing/page.tsx");
    expect(pages).toContain("./waivers/print/page.tsx");
    expect(pages.length).toBeGreaterThan(15);
  });

  it.each(Object.keys(PAGES).map((page) => page.slice(2)))("%s", async (page) => {
    const options = await gateOf(`./${page}`);
    expect(typeof options?.allow).toBe("function");
    const { db, shop } = ctx;
    const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    expect(await options?.allow?.(db, shop.id, owner)).toBe(true);
    expect(await options?.allow?.(db, shop.id, captain)).toBe(false);
  });
});
