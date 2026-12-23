import { eq } from "drizzle-orm";
import { z } from "zod";
import "@/test/harness";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { shops, tripsWithDeleted } from "@/db/schema";
import {
  assignedPublicStaffProfiles,
  listPublicStaffProfiles,
} from "@/features/public-site/public-staff-profiles";
import { fileScopedShopContext } from "@/test/db";

import { POST } from "./route";

const ctx = fileScopedShopContext();
beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "");
  vi.stubEnv("DIVEDAY_E2E_SECRET", "profile-fact-secret");
});
afterEach(() => vi.unstubAllEnvs());
const request = (slug: string) =>
  new Request("http://localhost/api/test/shop", {
    method: "POST",
    headers: { authorization: "Bearer profile-fact-secret", "content-type": "application/json" },
    body: JSON.stringify({ slug, facts: ["publicStaffProfile"] }),
  });
it("refuses the private profile fact on the shared demo without publishing anyone", async () => {
  // The demo publishes its crew on purpose; the fact must change none of it.
  const seeded = await listPublicStaffProfiles(ctx.db, ctx.shop.id);
  expect(seeded.length).toBeGreaterThan(0);
  expect((await POST(request(ctx.shop.slug))).status).toBe(404);
  expect(await listPublicStaffProfiles(ctx.db, ctx.shop.id)).toEqual(seeded);
});
it("publishes explicit fictional content from an available assigned instructor in a private shop", async () => {
  const slug = "private-public-profile-fixture";
  const seeded = await listPublicStaffProfiles(ctx.db, ctx.shop.id);
  await ctx.db.update(shops).set({ slug }).where(eq(shops.id, ctx.shop.id));
  const response = await POST(request(slug));
  expect(response.status).toBe(200);
  const { values } = await response.json();
  const fact = z
    .looseObject({
      tripId: z.string(),
      courseSlug: z.string(),
      firstName: z.string(),
      description: z.string(),
    })
    .parse(values.publicStaffProfile);
  expect(fact.courseSlug).toBeTruthy();
  const [trip] = await ctx.db
    .select()
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.id, fact.tripId));
  if (!trip) throw new Error("fixture trip missing");
  const published = await listPublicStaffProfiles(ctx.db, ctx.shop.id);
  expect(published).toContainEqual(
    expect.objectContaining({ description: fact.description, photoUrls: [] }),
  );
  expect(published).not.toEqual(seeded);
  expect(
    await assignedPublicStaffProfiles(ctx.db, ctx.shop.id, [trip], ctx.shop.timezone, true),
  ).toEqual([expect.objectContaining({ firstName: fact.firstName })]);
});
