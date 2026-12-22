// @vitest-environment node
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { courses, personRoles, shops } from "@/db/schema";
import {
  COURSE_PREVIEW_PARAM,
  coursePreviewIsValid,
} from "@/features/training/course-preview-gate";
import { fileScopedShopContext } from "@/test/db";
import { signInAsPerson } from "@/test/harness";
import { redirectedTo, SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { GET } from "./route";

const ctx = fileScopedShopContext();

let captainId: string;
let courseSlug: string;

beforeEach(async () => {
  captainId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
  await signInAsPerson(captainId, { claims: { roles: ["owner"] } });
  const [course] = await ctx.db
    .select({ slug: courses.slug })
    .from(courses)
    .where(eq(courses.shopId, ctx.shop.id))
    .limit(1);
  if (!course) throw new Error("seeded course missing");
  courseSlug = course.slug;
});

function preview(shopSlug = ctx.shop.slug, slug = courseSlug) {
  return GET(new Request("https://diveday.test/preview"), {
    params: Promise.resolve({ shopSlug, slug }),
  });
}

describe("GET /shop/[shopSlug]/courses/[slug]/preview", () => {
  it("sends live staff to the course with a token that opens it", async () => {
    const response = await preview();

    expect(response.status).toBe(307);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const target = new URL(response.headers.get("Location") ?? "", "https://diveday.test");
    const token = target.searchParams.get(COURSE_PREVIEW_PARAM);
    expect(coursePreviewIsValid(token, ctx.shop.slug, courseSlug)).toBe(true);
  });

  it("mints nothing under another shop's slug, or for a course that is not there", async () => {
    for (const response of [await preview("rival-reef"), await preview(undefined, "no-course")]) {
      expect(response.status).toBe(404);
      expect(response.headers.get("Location")).toBeNull();
    }
  });

  it("mints nothing for a shop with courses switched off", async () => {
    await ctx.db.update(shops).set({ coursesEnabled: false }).where(eq(shops.id, ctx.shop.id));

    expect((await preview()).status).toBe(404);
  });

  it("sends a staffer whose roles were taken away to sign in, whatever the session says", async () => {
    await ctx.db.delete(personRoles).where(eq(personRoles.personId, captainId));

    expect(await redirectedTo(() => preview())).toBe("/sign-in?session=ended");
  });
});
