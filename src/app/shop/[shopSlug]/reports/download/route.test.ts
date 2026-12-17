import { beforeEach, describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

/**
 * **The report's file is the session's shop's, under its own slug** (the
 * w4 security review): `/shop/<another-slug>/reports/download` is a 404,
 * never this shop's numbers under that shop's name.
 */
const ctx = fileScopedShopContext();

import { signInAsPerson } from "@/test/harness";
import { GET } from "./route";

const download = (slug: string) =>
  GET(new Request(`http://localhost/shop/${slug}/reports/download?year=2026`), {
    params: Promise.resolve({ shopSlug: slug }),
  });

beforeEach(async () => {
  const { db, shop } = ctx;
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(personId, { claims: { roles: ["owner"] } });
});

describe("GET /shop/[shopSlug]/reports/download", () => {
  it("serves the owner's own shop under its own slug", async () => {
    expect((await download(ctx.shop.slug)).status).toBe(200);
  });

  it("is a 404 under any other shop's slug", async () => {
    expect((await download("another-shop")).status).toBe(404);
  });
});
