// @vitest-environment node
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { shops } from "@/db/schema";
import { COMPUTER_CSV_TEMPLATE } from "@/lib/after-the-dive/computer-import";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { GET } from "./route";

const ctx = fileScopedShopContext();

beforeEach(async () => {
  await signInAsPerson(await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL));
});

async function template(computerDivesEnabled: boolean, shopSlug = ctx.shop.slug) {
  await ctx.db.update(shops).set({ computerDivesEnabled }).where(eq(shops.id, ctx.shop.id));
  return GET(new Request("https://diveday.test/template"), {
    params: Promise.resolve({ shopSlug }),
  });
}

describe("the dive computer CSV template", () => {
  it("downloads for staff of a shop that records computer dives", async () => {
    const response = await template(true);

    expect(await response.text()).toBe(COMPUTER_CSV_TEMPLATE);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  });

  it("is a 404 with the feature off, and under another shop's slug", async () => {
    expect((await template(false)).status).toBe(404);
    expect((await template(true, "rival-reef")).status).toBe(404);
  });
});
