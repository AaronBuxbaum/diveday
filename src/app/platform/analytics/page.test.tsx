import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth } from "@/db/accounts/auth";
import { getDb } from "@/db/client";
import { siteVisits, userAccounts } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { NotFound, Redirected } from "@/test/harness";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { AnalyticsBody } from "./page";

const ctx = fileScopedShopContext();
const body = (days?: string) => AnalyticsBody({ searchParams: Promise.resolve({ days }) });

beforeEach(async () => {
  vi.mocked(getDb).mockResolvedValue(ctx.db);
  const personId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(auth).mockResolvedValue(
    staffSession({ shopId: ctx.shop.id, shopSlug: ctx.shop.slug, personId }),
  );
  await ctx.db
    .update(userAccounts)
    .set({ emailVerified: true, emailVerifiedAt: nowDate() })
    .where(eq(userAccounts.personId, personId));
  vi.stubEnv("FOUNDER_DIGEST_EMAIL", SEEDED_OWNER_EMAIL);
});
afterEach(() => vi.unstubAllEnvs());

it("says there is nothing yet before the first visitor", async () => {
  expect(renderToStaticMarkup(await body())).toContain("No visitors yet");
});

it("names a visitor's source and campaign", async () => {
  await ctx.db.insert(siteVisits).values({
    kind: "view",
    area: "marketing",
    page: "/hello",
    source: "email",
    campaign: "december",
    visitor: "v1",
    device: "phone",
  });
  const html = renderToStaticMarkup(await body("7"));
  expect(html).toContain("1 visitor");
  expect(html).toContain("email (december)");
});

it("is not found for any other shop's owner", async () => {
  vi.stubEnv("FOUNDER_DIGEST_EMAIL", "else@example.test");
  await expect(body()).rejects.toThrow(NotFound);
});

it("sends a reader with no session to sign in", async () => {
  vi.mocked(auth).mockResolvedValue(null);
  await expect(body()).rejects.toThrow(Redirected);
});
