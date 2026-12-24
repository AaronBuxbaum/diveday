import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth } from "@/db/accounts/auth";
import { getDb } from "@/db/client";
import { userAccounts } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { NotFound, Redirected } from "@/test/harness";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { PlatformHealthBody } from "./page";

const ctx = fileScopedShopContext();
let ownerId: string;

async function confirm(emailVerified: boolean) {
  await ctx.db
    .update(userAccounts)
    .set({ emailVerified, emailVerifiedAt: emailVerified ? nowDate() : null })
    .where(eq(userAccounts.personId, ownerId));
}

beforeEach(async () => {
  vi.mocked(getDb).mockResolvedValue(ctx.db);
  ownerId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_OWNER_EMAIL);
  vi.mocked(auth).mockResolvedValue(
    staffSession({ shopId: ctx.shop.id, shopSlug: ctx.shop.slug, personId: ownerId }),
  );
  vi.stubEnv("FOUNDER_DIGEST_EMAIL", SEEDED_OWNER_EMAIL);
  await confirm(true);
});
afterEach(() => vi.unstubAllEnvs());

it("opens for the confirmed account the digest is mailed to", async () => {
  expect(renderToStaticMarkup(await PlatformHealthBody())).toContain("CloudWatch alarms");
});

it("sends a reader with no session to sign in", async () => {
  vi.mocked(auth).mockResolvedValue(null);
  await expect(PlatformHealthBody()).rejects.toThrow(Redirected);
});

it.each([
  ["no address is set", () => vi.stubEnv("FOUNDER_DIGEST_EMAIL", "")],
  ["the address is somebody else's", () => vi.stubEnv("FOUNDER_DIGEST_EMAIL", "else@example.test")],
  ["the account never confirmed its address", () => confirm(false)],
])("is not found for a shop owner when %s", async (_name, arrange) => {
  await arrange();
  await expect(PlatformHealthBody()).rejects.toThrow(NotFound);
});
