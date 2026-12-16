import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { waiverTemplates } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { getCurrentWaiverTemplate } from "@/db/waivers/waivers-templates";
import { shopClock } from "@/features/day/shop-clock";
import { nowDate } from "@/lib/time/clock";
import { questionnaireForJurisdiction } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { routeSource } from "@/test/route-source";
import {
  redirectedTo,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";
import { SheetDocument } from "../../../print/_components/SheetDocument";
import { ShopSheet } from "../../../print/_components/ShopSheet";
import { BlankRelease } from "./BlankRelease";
import { BlankReleasePageBody } from "./page-body";

const ctx = fileScopedShopContext();

vi.mock("next/headers", () => nextHeadersStub());
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));

const DECLARATION = routeSource(import.meta.dirname, "page.tsx")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/.*$/gm, "");

type Props = Record<string, unknown> & { children?: unknown };
type Element = ReactElement<Props>;

async function blankRelease() {
  const shop = await getShopById(ctx.db, ctx.shop.id);
  if (!shop) throw new Error("demo shop missing");
  const owner = await seededStaffPersonId(ctx.db, shop.id, SEEDED_OWNER_EMAIL);
  return BlankReleasePageBody({
    surface: {
      db: ctx.db,
      shop,
      clock: shopClock(shop),
      session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
    },
    params: { shopSlug: shop.slug },
    searchParams: {},
  });
}

function everyElement(node: unknown, found: Element[] = []): Element[] {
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

describe("the blank release page", () => {
  it("keeps the editor's gate: the release is owner and manager work", async () => {
    expect(DECLARATION).toContain(
      'allow: canPersonManageWaiverTemplates,\n  refusal: { notice: "waivers-not-authorized" },',
    );
    expect(everyElement(await blankRelease()).length).toBeGreaterThan(0);
    await ctx.db
      .update(waiverTemplates)
      .set({ deletedAt: nowDate() })
      .where(eq(waiverTemplates.shopId, ctx.shop.id));
    expect(await getCurrentWaiverTemplate(ctx.db, ctx.shop.id)).toBeNull();
    expect(await redirectedTo(blankRelease)).toBe(`/shop/${ctx.shop.slug}/settings/waivers`);
  });

  it("is a sheet of the shop's paper around the release, and no fork", async () => {
    const current = await getCurrentWaiverTemplate(ctx.db, ctx.shop.id);
    if (!current) throw new Error("the seed has no release");
    const document = (await blankRelease()) as Element;
    expect(document.type).toBe(SheetDocument);
    const sheet = document.props.children as Element;
    expect(sheet.type).toBe(ShopSheet);
    const release = sheet.props.children as Element;
    expect(release.type).toBe(BlankRelease);
    expect(release.props).toMatchObject({
      version: current.version,
      body: current.body,
      shopQuestions: current.questions,
      questionnaire: questionnaireForJurisdiction(ctx.shop.jurisdiction),
    });
    const types = everyElement(document).map((element) => element.type);
    expect(types).toEqual([SheetDocument, ShopSheet, BlankRelease]);
    const classes = everyElement(document).map((element) => String(element.props.className ?? ""));
    expect(classes.filter((name) => name.includes("print:"))).toEqual([]);
    expect(
      Object.keys(document.props)
        .filter((key) => /print/i.test(key))
        .sort(),
    ).toEqual(["printLabel"]);
  });
});
