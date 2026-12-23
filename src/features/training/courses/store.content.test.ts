import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { courseTemplateSnapshot, getCourseTemplate } from "@/content/course-templates";
import { courses, shops } from "@/db/schema/index";
import { listShopsForSitemap } from "@/db/shop-setup/shops";
import { createTrip, listUpcomingSessionsForCourse } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowMs } from "@/lib/time/clock";
import { pullAsOwner } from "@/test/course-template-pull";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import { record } from "@/test/narrow";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  editCourse,
  editCourseContent,
  getCourseBySlug,
  getCourseTemplateUpdate,
  listActiveCourses,
  listActiveCoursesForSitemap,
  pullCourseTemplateUpdates,
  setCourseVisibility,
} from "./store";
import { createCourse, listCourses } from "./store.test-support";

const ctx = fileScopedShopContext();

async function courseContext() {
  const { db, shop } = ctx;
  const sessions = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const discover = sessions.find((session) => session.course?.title === "Discover Scuba Diving");
  if (!discover) throw new Error("discover session missing");
  return { db, shop, discover };
}

const emptyContent = {
  summary: null,
  overview: null,
  heroImageUrl: null,
  heroImageAlt: null,
  galleryPhotos: [],
  durationText: null,
  groupSizeText: null,
  prerequisiteNote: null,
  includes: [],
  excludes: [],
  scheduleDays: [],
  faqs: [],
  learningMaterials: [],
  isIntroCourse: false,
};

describe("course content and public pages (in-memory PGlite)", () => {
  it("saves the marketing page without touching pricing, the cert gate, or the agency age", async () => {
    const { db, shop } = ctx;
    const course = await createCourse(db, {
      shopId: shop.id,
      title: "Cavern Diver",
      priceCents: 32500,
      // The minimum age is the agency's, set at creation and never edited on the
      // page — a content save must leave it exactly where it was.
      minimumAge: 15,
      minimumCertificationLevel: "open_water",
    });
    if (!course) throw new Error("course not created");

    const saved = await editCourseContent(db, shop.id, course.id, {
      ...emptyContent,
      summary: "Plan and make dives to 40 meters",
      overview: "Four training dives over two days.",
      durationText: "2 days",
      includes: ["Four dives", "Tanks and weights"],
      scheduleDays: [
        { title: "Day 1", startTime: "08:00", endTime: "14:00", items: ["Dives 1–2"] },
      ],
      faqs: [{ question: "Do I need a computer?", answer: "We rent one." }],
    });
    expect(saved.ok).toBe(true);
    expect(saved.ok && saved.course).toMatchObject({
      summary: "Plan and make dives to 40 meters",
      minimumAge: 15,
      priceCents: 32500,
      minimumCertificationLevel: "open_water",
    });
    expect(saved.ok && saved.course.faqs).toEqual([
      { question: "Do I need a computer?", answer: "We rent one." },
    ]);
  });

  /**
   * **Two writers, one page, and the second must not silently revert the
   * first.** `editCourseContent` writes every field it is given, so the loss
   * is the whole page — nine sections, pricing, photos, the day-by-day plan and
   * the FAQ — not one field.
   */
  it("refuses a save whose generation has moved on", async () => {
    const { db, shop } = ctx;
    const [course] = await listCourses(db, shop.id);
    if (!course) throw new Error("expected a seeded course");
    const asBothTabsSawIt = course.rowVersion;

    const first = await editCourseContent(
      db,
      shop.id,
      course.id,
      { ...emptyContent, summary: "Saved by the first tab" },
      { expectedVersion: asBothTabsSawIt },
    );
    expect(first.ok).toBe(true);

    // The second tab still holds the generation it loaded.
    const second = await editCourseContent(
      db,
      shop.id,
      course.id,
      { ...emptyContent, summary: "Saved by the second tab" },
      { expectedVersion: asBothTabsSawIt },
    );
    expect(second).toEqual({ ok: false, reason: "conflict" });

    // And the refusal wrote nothing — the first tab's page is intact.
    const [after] = await listCourses(db, shop.id);
    expect(after?.summary).toBe("Saved by the first tab");
  });

  /**
   * **A row nobody has ever saved still has a generation, and it is zero.**
   * The first cut of this compared timestamps and fell back to `created_at` for
   * exactly this case — which is how it acquired a comparison that cannot
   * succeed on real Postgres. `NOT NULL DEFAULT 0` makes the case ordinary.
   */
  it("protects a course that has never been saved", async () => {
    const { db, shop } = ctx;
    const [course] = await listCourses(db, shop.id);
    if (!course) throw new Error("expected a seeded course");
    expect(course.rowVersion).toBe(0);

    const first = await editCourseContent(
      db,
      shop.id,
      course.id,
      { ...emptyContent, summary: "First" },
      { expectedVersion: 0 },
    );
    expect(first.ok).toBe(true);
    expect(
      await editCourseContent(
        db,
        shop.id,
        course.id,
        { ...emptyContent, summary: "Second" },
        { expectedVersion: 0 },
      ),
    ).toEqual({ ok: false, reason: "conflict" });
  });

  /**
   * **The expand/contract half.** The migration runs while the previous release
   * is still serving, and a page rendered by that release sends no hidden field
   * at all. Refusing those would break every save for as long as the two
   * releases overlap.
   */
  it("allows a save that carries no generation, because the page may predate the column", async () => {
    const { db, shop } = ctx;
    const [course] = await listCourses(db, shop.id);
    if (!course) throw new Error("expected a seeded course");
    await editCourseContent(db, shop.id, course.id, { ...emptyContent, summary: "First" });
    const second = await editCourseContent(db, shop.id, course.id, {
      ...emptyContent,
      summary: "Second",
    });
    expect(second.ok).toBe(true);
  });

  it("says `missing` rather than `conflict` for another shop's course", async () => {
    // Different words for different situations: a generation that moved is
    // somebody else's edit; a row that is not there is not this shop's.
    const { db, shop } = ctx;
    const [course] = await listCourses(db, shop.id);
    if (!course) throw new Error("expected a seeded course");
    expect(
      await editCourseContent(db, randomUUID(), course.id, emptyContent, {
        expectedVersion: course.rowVersion,
      }),
    ).toEqual({ ok: false, reason: "missing" });
  });

  it("stores each gallery caption on the photo it belongs to, and reads it back paired", async () => {
    // DATA-L4: captions used to live in a second jsonb array lined up by
    // position, so nothing in the round trip could tell a shifted caption from
    // a correct one. Now the pairing survives the database because it *is* the
    // row — a caption cannot arrive under a different photo than it left under.
    const { db, shop } = ctx;
    const course = await createCourse(db, { shopId: shop.id, title: "Cavern Diver" });
    if (!course) throw new Error("course not created");

    await editCourseContent(db, shop.id, course.id, {
      ...emptyContent,
      galleryPhotos: [
        { url: "/a.jpg", alt: "Fitting a mask" },
        // A blank caption is "no caption yet", and it stays attached to its own
        // photo rather than pulling the next one up a slot.
        { url: "/b.jpg", alt: "" },
        { url: "/c.jpg", alt: "Surfacing at the mooring" },
      ],
    });

    expect((await getCourseBySlug(db, shop.id, course.slug))?.galleryPhotos).toEqual([
      { url: "/a.jpg", alt: "Fitting a mask" },
      { url: "/b.jpg", alt: "" },
      { url: "/c.jpg", alt: "Surfacing at the mooring" },
    ]);
  });

  it("holds the gallery in one column — the superseded pair is gone from the table", async () => {
    // The contract half of DATA-L4 (20260806105408_drop-course-legacy-gallery).
    // The dual-write that kept `image_urls`/`image_alts` in step for one
    // release is deleted, so what this asserts is that a gallery save touches
    // nothing but `gallery_photos` and the two old columns are not merely
    // unwritten but absent — a re-added write would fail here rather than
    // quietly resurrect the parallel-array shape.
    const { db, shop } = ctx;
    const course = await createCourse(db, { shopId: shop.id, title: "Cavern Diver" });
    if (!course) throw new Error("course not created");

    await editCourseContent(db, shop.id, course.id, {
      ...emptyContent,
      galleryPhotos: [
        { url: "/a.jpg", alt: "Fitting a mask" },
        { url: "/b.jpg", alt: "" },
      ],
    });

    const [row] = await db
      .select({ galleryPhotos: courses.galleryPhotos })
      .from(courses)
      .where(eq(courses.id, course.id));
    expect(row?.galleryPhotos).toEqual([
      { url: "/a.jpg", alt: "Fitting a mask" },
      { url: "/b.jpg", alt: "" },
    ]);

    const columns = await db.execute(
      sql`SELECT "column_name" FROM information_schema.columns WHERE "table_name" = 'courses'`,
    );
    const names = columns.rows.map((entry) => record(entry).column_name);
    expect(names).toContain("gallery_photos");
    expect(names).not.toContain("image_urls");
    expect(names).not.toContain("image_alts");
  });

  it("clears the gallery to an empty list rather than a null", async () => {
    const { db, shop } = ctx;
    const course = await createCourse(db, {
      shopId: shop.id,
      title: "Cavern Diver",
      galleryPhotos: [{ url: "/a.jpg", alt: "Fitting a mask" }],
    });
    if (!course) throw new Error("course not created");

    await editCourseContent(db, shop.id, course.id, { ...emptyContent, galleryPhotos: [] });

    expect((await getCourseBySlug(db, shop.id, course.slug))?.galleryPhotos).toEqual([]);
  });

  it("hides a course from scheduling without deleting it — staff can still find and reshow it", async () => {
    const { db, shop } = ctx;
    const course = await createCourse(db, { shopId: shop.id, title: "Cavern Diver" });
    if (!course) throw new Error("course not created");

    const isActive = async () =>
      (await listActiveCourses(db, shop.id)).some((entry) => entry.id === course.id);

    expect(await isActive()).toBe(true);
    await setCourseVisibility(db, shop.id, course.id, false);
    expect(await isActive()).toBe(false);
    expect((await getCourseBySlug(db, shop.id, course.slug))?.id).toBe(course.id);

    expect((await setCourseVisibility(db, shop.id, course.id, true))?.isActive).toBe(true);
    expect(await isActive()).toBe(true);
  });

  it("finds a course by its public slug, scoped to the shop", async () => {
    const { db, shop } = ctx;
    // A title the seeded catalog does not already carry, so this exercises
    // slug minting rather than colliding with the shop's own course list.
    const course = await createCourse(db, { shopId: shop.id, title: "Cavern Diver" });
    expect((await getCourseBySlug(db, shop.id, "cavern-diver"))?.id).toBe(course?.id);
    expect(await getCourseBySlug(db, crypto.randomUUID(), "cavern-diver")).toBeNull();
  });

  it("lists a course's bookable sessions and leaves past ones behind", async () => {
    const { db, shop, discover } = await courseContext();
    const courseId = discover.courseId;
    if (!courseId) throw new Error("discover session has no course");

    const sessions = await listUpcomingSessionsForCourse(db, shop.id, courseId);
    expect(sessions.map((session) => session.id)).toContain(discover.id);
    expect(sessions[0]).toHaveProperty("booked");

    const distantFuture = new Date(nowMs() + 365 * 24 * 60 * 60 * 1000);
    expect(await listUpcomingSessionsForCourse(db, shop.id, courseId, distantFuture)).toEqual([]);
  });
});

describe("sitemap queries (in-memory PGlite)", () => {
  it("includes a live shop's schedule and active course, and excludes hidden courses and demo shops", async () => {
    const db = await unseededTestDb();
    const [liveShop] = await db
      .insert(shops)
      .values({ name: "Live Shop", slug: "live-shop-sitemap", timezone: "America/New_York" })
      .returning();
    if (!liveShop) throw new Error("setup live shop insert failed");
    const [demoShop] = await db
      .insert(shops)
      .values({
        name: "Demo Shop",
        slug: "demo-shop-sitemap",
        timezone: "America/New_York",
        isDemo: true,
      })
      .returning();
    if (!demoShop) throw new Error("setup demo shop insert failed");

    await createCourse(db, {
      shopId: liveShop.id,
      title: "Visible Course",
      slug: "visible-course",
    });
    const hidden = await createCourse(db, {
      shopId: liveShop.id,
      title: "Hidden Course",
      slug: "hidden-course",
    });
    if (!hidden) throw new Error("setup hidden course insert failed");
    await setCourseVisibility(db, liveShop.id, hidden.id, false);
    await createCourse(db, {
      shopId: demoShop.id,
      title: "Demo Course",
      slug: "demo-course",
    });

    // A shop only reaches the sitemap once it has published a departure
    // (ADR 20260813-search-listing-is-a-choice) — an active course alone puts
    // the *course* page in, not the schedule.
    expect((await listShopsForSitemap(db)).map((row) => row.slug)).not.toContain(
      "live-shop-sitemap",
    );
    await createTrip(db, {
      shopId: liveShop.id,
      title: "Sitemap Reef",
      startsAt: new Date("2026-09-01T13:00:00.000Z"),
      endsAt: new Date("2026-09-01T17:00:00.000Z"),
      capacity: 6,
      plannedDives: 2,
    });

    const shopRows = await listShopsForSitemap(db);
    // `/llms.txt` reads the name; no package, review or Morning Report lists no such page.
    const off = { packages: false, reviews: false, morningReport: false };
    const live = { slug: "live-shop-sitemap", name: "Live Shop", ...off };
    expect(shopRows).toContainEqual(live);
    expect(shopRows.map((row) => row.slug)).not.toContain("demo-shop-sitemap");

    const courseRows = await listActiveCoursesForSitemap(db);
    expect(courseRows).toContainEqual({
      shopSlug: "live-shop-sitemap",
      courseSlug: "visible-course",
    });
    expect(courseRows).not.toContainEqual(expect.objectContaining({ courseSlug: "hidden-course" }));
    expect(courseRows).not.toContainEqual(
      expect.objectContaining({ shopSlug: "demo-shop-sitemap" }),
    );
  });
});

describe("course template updates", () => {
  it("merges a newer template while preserving shop prose and operational fields", async () => {
    const { db, shop } = ctx;
    const course = await getCourseBySlug(db, shop.id, "open-water-diver");
    const template = getCourseTemplate("open-water-diver");
    if (!course || !template) throw new Error("seeded course template fixture missing");

    const latest = courseTemplateSnapshot(template);
    const baseline = {
      ...latest,
      summary: "How to become a certified PADI Open Water Diver",
    };
    await db
      .update(courses)
      .set({
        summary: baseline.summary,
        overview: "The shop’s own welcome and arrival details.",
        sourceTemplateVersion: 1,
        sourceTemplateSnapshot: baseline,
      })
      .where(and(eq(courses.id, course.id), eq(courses.shopId, shop.id)));

    const pending = await getCourseTemplateUpdate(db, shop.id, course.id);
    expect(pending?.latestVersion).toBe(template.version);
    expect(pending?.diff).toEqual([
      expect.objectContaining({ field: "summary", shopChanged: false }),
      expect.objectContaining({ field: "overview", shopChanged: true }),
    ]);

    const [beforePull] = await db.select().from(courses).where(eq(courses.id, course.id));
    const result = await pullAsOwner(db, shop.id, course.id, "preserve-shop-edits");
    expect(result.status).toBe("updated");
    const [updated] = await db.select().from(courses).where(eq(courses.id, course.id));
    expect(updated).toMatchObject({
      summary: latest.summary,
      overview: "The shop’s own welcome and arrival details.",
      sourceTemplateVersion: template.version,
      priceCents: course.priceCents,
      heroImageUrl: course.heroImageUrl,
    });

    // **A pull is a second writer of the prose the editor owns**, so it moves
    // the edit generation like any other. If it did not, an editor opened
    // before the pull would silently revert it on its next save — the
    // two-tab overwrite, with the template pull as the second tab. It did not until a
    // `security-reviewer` pass named it.
    expect(updated?.rowVersion).toBe((beforePull?.rowVersion ?? 0) + 1);
    expect(
      await editCourseContent(db, shop.id, course.id, emptyContent, {
        expectedVersion: beforePull?.rowVersion ?? 0,
      }),
    ).toEqual({ ok: false, reason: "conflict" });
  });

  it("cannot pull a course through another shop's tenant scope", async () => {
    const { db, shop } = ctx;
    const course = await getCourseBySlug(db, shop.id, "open-water-diver");
    if (!course) throw new Error("seeded course missing");
    const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const elsewhere = "00000000-0000-4000-8000-000000000000";
    expect(
      await pullCourseTemplateUpdates(db, elsewhere, course.id, "replace-template-copy", owner),
    ).toEqual({
      status: "unavailable",
    });
  });

  it("stores a private-session price without hiding the course definition", async () => {
    const { db, shop } = ctx;
    const course = await createCourse(db, {
      shopId: shop.id,
      title: "Private Navigation",
      slug: "private-navigation",
      privatePriceCents: 65000,
    });
    if (!course) throw new Error("course not created");
    expect(course.privatePriceCents).toBe(65000);

    const fetched = await getCourseBySlug(db, shop.id, "private-navigation");
    expect(fetched?.privatePriceCents).toBe(65000);

    const activeList = await listActiveCourses(db, shop.id);
    const found = activeList.find((c) => c.slug === "private-navigation");
    expect(found?.privatePriceCents).toBe(65000);

    const updated = await editCourse(db, shop.id, course.id, {
      privatePriceCents: 72000,
    });
    expect(updated?.privatePriceCents).toBe(72000);
  });
});
