// @vitest-environment node
import { describe, expect, it } from "vitest";
import { courses, shops } from "@/db/schema/index";
import { nextSessionStartByCourse } from "@/db/trips/trips";
import { canonicalAgency } from "@/lib/training/courses";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import {
  courseIdsEverOnBoard,
  hasActiveCourses,
  listActiveCourses,
  pagedCourses,
  setCourseVisibility,
} from "./store";
import { createCourse, listCourses } from "./store.test-support";

const ctx = fileScopedShopContext();

describe("pagedCourses pagination (in-memory PGlite)", () => {
  it("pages by number and never repeats or skips a course", async () => {
    const { db, shop } = ctx;

    const all = await listCourses(db, shop.id);
    expect(all.length).toBeGreaterThan(0);

    const first = await pagedCourses(db, shop.id, { page: 1, limit: 3 });
    expect(first.total).toBe(all.length);
    expect(first.pageCount).toBe(Math.ceil(all.length / 3));

    const seen: string[] = [];
    for (let page = 1; page <= first.pageCount; page++) {
      const chunk = await pagedCourses(db, shop.id, { page, limit: 3 });
      expect(chunk.page).toBe(page);
      expect(chunk.pageCount).toBe(first.pageCount);
      expect(chunk.total).toBe(all.length);
      expect(chunk.courses.length).toBeLessThanOrEqual(3);
      seen.push(...chunk.courses.map((course) => course.id));
    }
    expect(seen).toEqual(all.map((course) => course.id));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("goes back a page as well as forward", async () => {
    const { db, shop } = ctx;
    const second = await pagedCourses(db, shop.id, { page: 2, limit: 3 });
    expect(second.page).toBe(2);
    const back = await pagedCourses(db, shop.id, { page: second.page - 1, limit: 3 });
    const first = await pagedCourses(db, shop.id, { page: 1, limit: 3 });
    expect(back.courses.map((course) => course.id)).toEqual(
      first.courses.map((course) => course.id),
    );
  });

  it("clamps a nonsensical or out-of-range page rather than showing an empty roster", async () => {
    const { db, shop } = ctx;
    const first = await pagedCourses(db, shop.id, { page: 1, limit: 3 });
    for (const requested of [0, -3, Number.NaN]) {
      const clamped = await pagedCourses(db, shop.id, { page: requested, limit: 3 });
      expect(clamped.page).toBe(1);
      expect(clamped.courses.map((course) => course.id)).toEqual(
        first.courses.map((course) => course.id),
      );
    }

    const past = await pagedCourses(db, shop.id, { page: 99, limit: 3 });
    expect(past.page).toBe(first.pageCount);
    expect(past.courses.length).toBeGreaterThan(0);
  });
});

/**
 * **55 courses, findable in one line**: a title
 * search, and views for a course with a session ahead, one on the catalog with
 * none, and one hidden from divers. The count narrows with the rows.
 */
describe("pagedCourses search and views", () => {
  it("finds a course by a piece of its title", async () => {
    const { db, shop } = ctx;
    const found = await pagedCourses(db, shop.id, { query: "rescue div", limit: 1000 });
    expect(found.courses.map((course) => course.title)).toContain("Rescue Diver");
    expect(found.courses.every((course) => /rescue div/i.test(course.title))).toBe(true);
    expect(found.total).toBe(found.courses.length);
  });

  it("splits the catalog into scheduled, not yet and hidden, agreeing with the row's next date", async () => {
    const { db, shop } = ctx;
    const all = await pagedCourses(db, shop.id, { limit: 1000 });
    const scheduled = await pagedCourses(db, shop.id, { view: "scheduled", limit: 1000 });
    const notYet = await pagedCourses(db, shop.id, { view: "notYet", limit: 1000 });
    const hidden = await pagedCourses(db, shop.id, { view: "hidden", limit: 1000 });
    expect(scheduled.total).toBeGreaterThan(0);
    expect(notYet.total).toBeGreaterThan(0);

    const next = await nextSessionStartByCourse(
      db,
      shop.id,
      all.courses.map((course) => course.id),
      "shop",
    );
    expect(scheduled.courses.every((course) => next.has(course.id))).toBe(true);
    expect(notYet.courses.some((course) => next.has(course.id))).toBe(false);
    expect(notYet.courses.every((course) => course.isActive)).toBe(true);
    expect(hidden.courses.every((course) => !course.isActive)).toBe(true);
  });

  it("puts a course a shop hides under Hidden", async () => {
    const { db, shop } = ctx;
    const [course] = (await pagedCourses(db, shop.id, { view: "notYet", limit: 1 })).courses;
    if (!course) throw new Error("expected a course with no session");
    await setCourseVisibility(db, shop.id, course.id, false);
    const hidden = await pagedCourses(db, shop.id, { view: "hidden", limit: 1000 });
    expect(hidden.courses.map((row) => row.id)).toContain(course.id);
  });
});

describe("courseIdsEverOnBoard", () => {
  it("names the courses with a session ahead or one that ran, and no others", async () => {
    const { db, shop } = ctx;
    const all = await pagedCourses(db, shop.id, { limit: 1000 });
    const ids = all.courses.map((course) => course.id);
    const onBoard = await courseIdsEverOnBoard(db, shop.id, ids);
    const next = await nextSessionStartByCourse(db, shop.id, ids, "shop");
    for (const id of next.keys()) expect(onBoard.has(id)).toBe(true);
    expect(onBoard.size).toBeLessThan(ids.length);
    expect(await courseIdsEverOnBoard(db, shop.id, [])).toEqual(new Set());
  });
});

/** Rank of a course's own cert gate, mirroring the SQL `asc nulls first` sort. */
function rankOf(level: string | null): number {
  return level === null
    ? -1
    : ["open_water", "advanced_open_water", "rescue", "divemaster", "instructor"].indexOf(level);
}

describe("progression order (in-memory PGlite)", () => {
  it("reads the catalog the way a shop teaches it, not alphabetically", async () => {
    const { db, shop } = ctx;
    const all = await listCourses(db, shop.id);
    expect(all.length).toBeGreaterThan(4);

    // **Non-decreasing within an agency, not across the catalog.** The roster
    // groups by agency (the tab strip retired with the grouping), so the shared
    // sort is agency-major and the ladder restarts at each group — asserting one
    // global sequence would be asserting that the grouping does not exist.
    for (const agency of new Set(all.map((course) => canonicalAgency(course.agency)))) {
      const ranks = all
        .filter((course) => canonicalAgency(course.agency) === agency)
        .map((course) => rankOf(course.minimumCertificationLevel));
      expect(ranks, `${agency} is out of progression order`).toEqual(
        [...ranks].sort((a, b) => a - b),
      );
    }
    // And the groups themselves do not interleave: one run per agency, or a
    // page boundary would split one.
    const agencies = all.map((course) => canonicalAgency(course.agency));
    expect(new Set(agencies).size).toBe(
      agencies.filter((agency, index) => agency !== agencies[index - 1]).length,
    );

    const titles = all.map((course) => course.title);
    // The concrete progression a counter conversation walks. Alphabetical
    // order would open on "Advanced Open Water Diver" — the course a diver
    // cannot yet take.
    expect(titles.indexOf("Discover Scuba Diving")).toBeLessThan(
      titles.indexOf("Open Water Diver"),
    );
    expect(titles.indexOf("Open Water Diver")).toBeLessThan(
      titles.indexOf("Advanced Open Water Diver"),
    );
    expect(titles.indexOf("Advanced Open Water Diver")).toBeLessThan(
      titles.indexOf("Rescue Diver"),
    );
    expect(titles.indexOf("Rescue Diver")).toBeLessThan(titles.indexOf("Divemaster"));
  });

  it("puts a taster ahead of the certification it leads into, at the same rung", async () => {
    const { db, shop } = ctx;
    // One agency's entry rung: the sort is agency-major, so PADI's tasters and
    // SSI's entry certifications interleave in the full list by design.
    const entry = (await listCourses(db, shop.id)).filter(
      (course) =>
        course.minimumCertificationLevel === null && canonicalAgency(course.agency) === "padi",
    );
    // Both tasters (DSD, Try Scuba) sit above both entry certifications.
    const lastIntro = entry.findLastIndex((course) => course.isIntroCourse);
    const firstCert = entry.findIndex((course) => !course.isIntroCourse);
    expect(lastIntro).toBeLessThan(firstCert);
  });

  it("orders the session picker the same way as the roster", async () => {
    const { db, shop } = ctx;
    const active = await listActiveCourses(db, shop.id);
    const roster = (await listCourses(db, shop.id)).filter((course) => course.isActive);
    expect(active.map((course) => course.id)).toEqual(roster.map((course) => course.id));
  });

  it("keeps a newly added course in its own place with no second edit", async () => {
    const { db, shop } = ctx;
    const created = await createCourse(db, {
      shopId: shop.id,
      title: "Zebra Wreck Specialty",
      minimumCertificationLevel: "open_water",
    });
    if (!created) throw new Error("course not created");

    const titles = (await listCourses(db, shop.id)).map((course) => course.title);
    // Last alphabetically, but it lands above every advanced-and-up course —
    // the shop-built path it replaced would simply never have shown it.
    expect(titles.indexOf("Zebra Wreck Specialty")).toBeLessThan(titles.indexOf("Rescue Diver"));
    expect(titles.indexOf("Open Water Diver")).toBeLessThan(
      titles.indexOf("Zebra Wreck Specialty"),
    );
  });
});

describe("agency groups (in-memory PGlite)", () => {
  it("orders the roster agency-major, so a group cannot interleave across a page", async () => {
    const { db, shop } = ctx;
    // Slice 9g of ADR 20260827-the-shops-shelves: the `?agency=` tabs retired
    // for agency *groups* in one ledger, and grouping composes with the Pager
    // only if the query sorts group-major. If it did not, page 2 would open a
    // second PADI heading below an SSI one and the ledger would read as two
    // catalogs.
    const { courses: rows } = await pagedCourses(db, shop.id, { limit: 1000 });
    const agencies = rows.map((course) => canonicalAgency(course.agency));
    expect(agencies.length).toBeGreaterThan(0);
    expect(agencies).toEqual([...agencies].sort());
    // Three since SDI's starter pages landed. The demo shop publishes every
    // template DiveDay ships, so this is "which agencies have templates"
    // rather than a claim about what one real shop teaches — what it pins is
    // that the groups are read off the catalog, not a hard-coded pair.
    expect([...new Set(agencies)]).toEqual(["padi", "sdi", "ssi"]);
  });

  it("keeps progression order inside each agency's run", async () => {
    const { db, shop } = ctx;
    const { courses: rows } = await pagedCourses(db, shop.id, { limit: 1000 });
    for (const agency of new Set(rows.map((course) => canonicalAgency(course.agency)))) {
      const ranks = rows
        .filter((course) => canonicalAgency(course.agency) === agency)
        .map((course) => rankOf(course.minimumCertificationLevel));
      expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    }
  });

  it("groups an agency nobody hard-coded — a CSV import can carry any of them", async () => {
    const { db, shop } = ctx;
    await createCourse(db, {
      shopId: shop.id,
      title: "BSAC Ocean Diver",
      agency: "bsac" as "padi",
    });
    const { courses: rows } = await pagedCourses(db, shop.id, { limit: 1000 });
    expect(rows.map((course) => canonicalAgency(course.agency))).toContain("bsac");
  });

  it("sorts the imported spellings of one agency into a single run", async () => {
    const { db, shop } = ctx;
    await db.insert(courses).values([
      {
        shopId: shop.id,
        title: "Imported Uppercase PADI",
        slug: "imported-uppercase-padi",
        agency: " PADI ",
      },
      {
        shopId: shop.id,
        title: "Imported Uppercase SSI",
        slug: "imported-uppercase-ssi",
        agency: "SSI",
      },
    ]);

    const { courses: rows } = await pagedCourses(db, shop.id, { limit: 1000 });
    const agencies = rows.map((course) => canonicalAgency(course.agency));
    // Still sorted, and still three runs: the whitespace and the case did not
    // buy " PADI " a heading of its own.
    expect(agencies).toEqual([...agencies].sort());
    expect([...new Set(agencies)]).toEqual(["padi", "sdi", "ssi"]);
    const padi = rows.filter((course) => canonicalAgency(course.agency) === "padi");
    expect(padi.map((course) => course.title)).toContain("Imported Uppercase PADI");
  });
});

/**
 * What decides whether the public header shows a "Courses" tab. A tab that
 * leads to an empty catalog is worse than no tab, and a tab that stays hidden
 * while the shop has courses makes them unreachable — that was the bug.
 */
describe("hasActiveCourses", () => {
  it("is false for a shop that teaches nothing, and never sees another shop's catalog", async () => {
    const db = await unseededTestDb();
    const [empty] = await db
      .insert(shops)
      .values({ name: "Empty Shop", slug: "empty-shop-nav", timezone: "America/New_York" })
      .returning();
    const [teaching] = await db
      .insert(shops)
      .values({ name: "Teaching Shop", slug: "teaching-shop-nav", timezone: "America/New_York" })
      .returning();
    if (!empty || !teaching) throw new Error("setup shop insert failed");
    await createCourse(db, { shopId: teaching.id, title: "Open Water", slug: "open-water-nav" });

    expect(await hasActiveCourses(db, empty.id)).toBe(false);
    expect(await hasActiveCourses(db, teaching.id)).toBe(true);
  });

  it("goes false again when the shop's last course is hidden, and true when it comes back", async () => {
    const db = await unseededTestDb();
    const [shop] = await db
      .insert(shops)
      .values({ name: "Toggling Shop", slug: "toggling-shop-nav", timezone: "America/New_York" })
      .returning();
    if (!shop) throw new Error("setup shop insert failed");
    const course = await createCourse(db, {
      shopId: shop.id,
      title: "Nitrox",
      slug: "nitrox-nav",
    });
    if (!course) throw new Error("setup course insert failed");

    expect(await hasActiveCourses(db, shop.id)).toBe(true);
    await setCourseVisibility(db, shop.id, course.id, false);
    expect(await hasActiveCourses(db, shop.id)).toBe(false);
    await setCourseVisibility(db, shop.id, course.id, true);
    expect(await hasActiveCourses(db, shop.id)).toBe(true);
  });
});
