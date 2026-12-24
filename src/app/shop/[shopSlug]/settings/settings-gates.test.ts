import { describe, expect, it, vi } from "vitest";
import { passesGate } from "@/features/accounts/person-gate";
import { requireShopSurface, type ShopSurfaceOptions } from "@/features/accounts/session";
import { fileScopedShopContext } from "@/test/db";
import "@/test/fake-session";
import { text } from "@/test/narrow";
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

const PAGES = import.meta.glob<{ default: (props: unknown) => Promise<unknown> }>("./**/page.tsx");

function paramsFor(page: string) {
  const segments = [...page.matchAll(/\[(\w+)\]/g)].map((match) => text(match[1]));
  return Object.fromEntries([
    ["shopSlug", ctx.shop.slug],
    ...segments.map((name) => [name, crypto.randomUUID()]),
  ]);
}

async function gateOf(page: string): Promise<ShopSurfaceOptions | undefined> {
  const load = PAGES[page];
  if (!load) throw new Error(`no page ${page}`);
  const { default: Page } = await load();
  vi.mocked(requireShopSurface).mockImplementation(async (_slug, options) => {
    throw new AskedTheSurface(options);
  });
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
    const allow = options?.allow;
    if (allow === undefined) throw new Error(`${page} names no gate`);
    expect(options?.refusal?.notice).toMatch(/not-authorized$/);
    const { db, shop } = ctx;
    const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    expect(await passesGate(db, shop.id, owner, allow)).toBe(true);
    expect(await passesGate(db, shop.id, captain, allow)).toBe(false);
  });

  it("keeps the blank waiver to those who manage waiver templates", async () => {
    expect(await gateOf("./waivers/print/page.tsx")).toEqual({
      allow: "manageWaiverTemplates",
      refusal: { notice: "waivers-not-authorized" },
    });
  });
});
