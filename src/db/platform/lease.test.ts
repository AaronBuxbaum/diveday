import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { platformBackupProgress } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  leaseClaim,
  leaseCleared,
  leaseFree,
  leaseHeldBy,
  leaseLapsed,
  platformBackupLease,
} from "./lease";

const ctx = fileScopedShopContext();
const LENGTH_MS = 10 * 60_000;
const lease = platformBackupLease;

async function claim(now: Date) {
  const claiming = leaseClaim(lease, now, LENGTH_MS);
  const rows = await ctx.db
    .update(platformBackupProgress)
    .set(claiming.set)
    .where(and(eq(platformBackupProgress.shopId, ctx.shop.id), leaseFree(lease, now)))
    .returning();
  return rows.length === 1 ? claiming.token : null;
}

async function release(token: string) {
  const rows = await ctx.db
    .update(platformBackupProgress)
    .set(leaseCleared(lease))
    .where(leaseHeldBy(lease, token))
    .returning();
  return rows.length;
}

async function row() {
  const [found] = await ctx.db
    .select()
    .from(platformBackupProgress)
    .where(eq(platformBackupProgress.shopId, ctx.shop.id));
  return found;
}

describe("a lease", () => {
  const now = nowDate();
  const later = (ms: number) => new Date(now.getTime() + ms);

  beforeEach(async () => {
    await ctx.db.insert(platformBackupProgress).values({ shopId: ctx.shop.id, lastAttemptAt: now });
  });

  it("goes to one of two claimers at the same instant", async () => {
    const tokens = (await Promise.all([claim(now), claim(now)])).filter((token) => token !== null);
    expect(tokens).toHaveLength(1);
    expect(await row()).toMatchObject({ leaseToken: tokens[0], leaseUntil: later(LENGTH_MS) });
  });

  it.each([
    { at: "a millisecond before it ends", ms: LENGTH_MS - 1, taken: false },
    { at: "at the instant it ends", ms: LENGTH_MS, taken: true },
    { at: "a millisecond after it ends", ms: LENGTH_MS + 1, taken: true },
  ])("asked for $at, is taken: $taken", async ({ ms, taken }) => {
    await claim(now);
    expect((await claim(later(ms))) !== null).toBe(taken);
  });

  it("has not lapsed when nobody ever held it", async () => {
    const lapsed = await ctx.db
      .select()
      .from(platformBackupProgress)
      .where(leaseLapsed(lease, later(LENGTH_MS)));
    expect(lapsed).toEqual([]);
  });

  it("ignores a release by the worker it was taken from", async () => {
    const stale = await claim(now);
    const current = await claim(later(LENGTH_MS));
    if (!stale || !current) throw new Error("both claims should land");
    expect(await release(stale)).toBe(0);
    expect(await row()).toMatchObject({ leaseToken: current });
    expect(await release(current)).toBe(1);
    expect(await row()).toMatchObject({ leaseToken: null, leaseUntil: null });
  });

  it("is extended under the token its holder already has", async () => {
    const token = await claim(now);
    if (!token) throw new Error("claim should land");
    expect(leaseClaim(lease, later(60_000), LENGTH_MS, token)).toEqual({
      token,
      set: { leaseToken: token, leaseUntil: later(LENGTH_MS + 60_000) },
    });
  });
});
