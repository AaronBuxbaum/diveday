import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { courses, peopleWithRemoved, shops } from "@/db/schema/index";
import { reseedShopMoneyInCurrency } from "@/db/shop-setup/shops.test-support";
import { readFormDraft } from "@/features/platform/form-drafts";
import { listActiveCourses } from "@/features/training/courses/store";
import { fileScopedShopContext } from "@/test/db";
import { fakeClaude, fakeClaudeMessage } from "@/test/fakes";
import { acceptSetupLine, readWebsiteForSetup, readWebsiteSetup } from "./website-setup";

const ctx = fileScopedShopContext();

beforeEach(async () => {
  await ctx.db.update(shops).set({ isDemo: false }).where(eq(shops.id, ctx.shop.id));
  await reseedShopMoneyInCurrency(ctx.db, ctx.shop.id, "jpy");
});

async function owner() {
  const [row] = await ctx.db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, ctx.shop.id))
    .limit(1);
  if (!row) throw new Error("no person");
  return row.id;
}

async function readYenSite() {
  const [course] = await listActiveCourses(ctx.db, ctx.shop.id);
  if (!course) throw new Error("seed has no course");
  const provider = fakeClaude({
    reply: () =>
      fakeClaudeMessage({
        text: JSON.stringify({
          tagline: null,
          description: null,
          phone: null,
          deskHours: null,
          coursePrices: [{ courseId: course.id, price: 52_000, source: "Open Water ¥52,000" }],
          departures: [
            { title: "Two-tank reef", startTime: "08:00", price: 15_500, source: "Reef ¥15,500" },
          ],
          policies: [],
          unreadable: false,
        }),
      }),
  });
  await readWebsiteForSetup(ctx.db, {
    shopId: ctx.shop.id,
    site: "https://www.bluereefdivers.com/",
    provider,
    env: { ANTHROPIC_API_KEY: "test-anthropic-key" },
  });
  const setup = await readWebsiteSetup(ctx.db, ctx.shop.id);
  return { course, lines: setup?.lines ?? [] };
}

describe("a zero-decimal shop's website prices", () => {
  it("stores a yen course price as yen, never a hundred times it", async () => {
    const { course, lines } = await readYenSite();
    const line = lines.find((candidate) => candidate.kind === "coursePrice");
    expect(line?.priceCents).toBe(52_000);
    const personId = await owner();
    await acceptSetupLine(ctx.db, { shopId: ctx.shop.id, personId, key: line?.key ?? "" });
    const [priced] = await ctx.db
      .select({ priceCents: courses.priceCents })
      .from(courses)
      .where(and(eq(courses.id, course.id), eq(courses.shopId, ctx.shop.id)));
    expect(priced?.priceCents).toBe(52_000);
  });

  it("prefills the board's draft with the yen the site asked", async () => {
    const { lines } = await readYenSite();
    const departure = lines.find((line) => line.kind === "departure");
    const personId = await owner();
    await acceptSetupLine(ctx.db, { shopId: ctx.shop.id, personId, key: departure?.key ?? "" });
    const draft = await readFormDraft(ctx.db, ctx.shop.id, personId, "add_departure");
    expect(draft?.fields).toMatchObject({ priceDollars: "15500" });
  });
});
