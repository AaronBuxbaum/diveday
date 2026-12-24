// @vitest-environment node
import { describe, expect, it } from "vitest";

import { fileScopedShopContext } from "@/test/db";
import { insertAll, insertCourse } from "@/test/rows";
import { nextCourseAfter } from "./course-certified";

const ctx = fileScopedShopContext();

describe("nextCourseAfter", () => {
  it("offers the issuing agency's course first, then the first by title", async () => {
    const { db, shop } = ctx;
    const gated = { shopId: shop.id, minimumCertificationLevel: "instructor" as const };
    await insertAll(db, insertCourse, [
      { ...gated, title: "Aaa other agency", slug: "next-aaa", agency: "next-other" },
      { ...gated, title: "Ccc issuing agency", slug: "next-ccc", agency: "next-issuing" },
      { ...gated, title: "Bbb issuing agency", slug: "next-bbb", agency: "next-issuing" },
      { ...gated, title: "Abb retired", slug: "next-abb", agency: "next-issuing", isActive: false },
      {
        ...gated,
        title: "Abc taster",
        slug: "next-abc",
        agency: "next-issuing",
        isIntroCourse: true,
      },
    ]);

    expect(await nextCourseAfter(db, shop.id, "instructor", " Next-Issuing ")).toEqual({
      title: "Bbb issuing agency",
      slug: "next-bbb",
    });
    expect(await nextCourseAfter(db, shop.id, "instructor", null)).toEqual({
      title: "Aaa other agency",
      slug: "next-aaa",
    });
    expect(
      await nextCourseAfter(db, "00000000-0000-4000-8000-000000000000", "instructor", null),
    ).toBeNull();
  });
});
