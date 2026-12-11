// @vitest-environment node
import { and, asc, eq, like } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { courseTemplateSnapshot, getCourseTemplate } from "@/content/course-templates";
import type { AppDb } from "@/db/client";
import { courses, tripRequirements, trips } from "@/db/schema/index";
import { createTrip } from "@/db/trips/trips";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import { nowMs } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { pullAsOwner } from "@/test/course-template-pull";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import { getCourseBySlug } from "./store";

const ctx = fileScopedShopContext();

const DAY_MS = 24 * 60 * 60 * 1000;
const TEMPLATE_SLUG = "advanced-open-water-diver";
const SESSION_TITLE = "Level model session";

type Level = CertificationLevel | null;
type Door = "open_session" | "sailed_session" | "pull_keeping_edits" | "pull_replacing";
type State = { courseLevel: Level; open: number; sailedUnder: Level[]; pulled: boolean };

const DOORS: readonly Door[] = [
  "open_session",
  "sailed_session",
  "pull_keeping_edits",
  "pull_replacing",
];

async function courseLevel(db: AppDb, shopId: string, courseId: string): Promise<Level> {
  const [row] = await db
    .select({ level: courses.minimumCertificationLevel })
    .from(courses)
    .where(and(eq(courses.id, courseId), eq(courses.shopId, shopId)));
  return row?.level ?? null;
}

async function sessionsOf(db: AppDb, shopId: string, courseId: string) {
  return db
    .select({ startsAt: trips.startsAt, level: tripRequirements.minimumCertificationLevel })
    .from(trips)
    .innerJoin(tripRequirements, eq(tripRequirements.tripId, trips.id))
    .where(
      and(
        eq(trips.shopId, shopId),
        eq(trips.courseId, courseId),
        like(trips.title, `${SESSION_TITLE}%`),
      ),
    )
    .orderBy(asc(trips.startsAt));
}

async function walkCourse(start: { courseLevel: Level; baselineLevel: Level }) {
  const { db, shop } = ctx;
  const template = getCourseTemplate(TEMPLATE_SLUG);
  const course = await getCourseBySlug(db, shop.id, TEMPLATE_SLUG);
  if (!template || !course) throw new Error("seeded course or template missing");
  await db
    .update(courses)
    .set({
      minimumCertificationLevel: start.courseLevel,
      sourceTemplateVersion: template.version - 1,
      sourceTemplateSnapshot: {
        ...courseTemplateSnapshot(template),
        minimumCertificationLevel: start.baselineLevel,
      },
    })
    .where(and(eq(courses.id, course.id), eq(courses.shopId, shop.id)));
  const initial: State = {
    courseLevel: start.courseLevel,
    open: 0,
    sailedUnder: [],
    pulled: false,
  };
  let created = 0;
  return walkEveryState<State, Door, null>({
    db,
    start: initial,
    startReal: null,
    maxDepth: 4,
    steps: () => DOORS,
    take: async (inside, { state }, door) => {
      let next = state;
      if (door === "open_session" || door === "sailed_session") {
        if (state.open + state.sailedUnder.length >= 3)
          return { accepted: false, state, real: null };
        created += 1;
        const startsAt = new Date(
          nowMs() + (door === "open_session" ? 180 * DAY_MS + created * DAY_MS : -created * DAY_MS),
        );
        const trip = await createTrip(inside, {
          shopId: shop.id,
          courseId: course.id,
          title: `${SESSION_TITLE} ${created}`,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
          capacity: 6,
        });
        if (!trip) throw new Error("model session not created");
        next =
          door === "open_session"
            ? { ...state, open: state.open + 1 }
            : { ...state, sailedUnder: [...state.sailedUnder, state.courseLevel].sort() };
      } else {
        const result = await pullAsOwner(
          inside,
          shop.id,
          course.id,
          door === "pull_keeping_edits" ? "preserve-shop-edits" : "replace-template-copy",
        );
        if (result.status !== "updated") return { accepted: false, state, real: null };
        next = {
          ...state,
          pulled: true,
          courseLevel: await courseLevel(inside, shop.id, course.id),
        };
      }
      const now = new Date(nowMs());
      const trail = JSON.stringify({ state, door });
      expect(await courseLevel(inside, shop.id, course.id), trail).toBe(next.courseLevel);
      const sessions = await sessionsOf(inside, shop.id, course.id);
      const sailed = sessions.filter((session) => hasSailed(session.startsAt, now));
      for (const session of sessions.filter((s) => !hasSailed(s.startsAt, now))) {
        expect(session.level, trail).toBe(next.courseLevel);
      }
      expect(sailed.map((session) => session.level).sort(), trail).toEqual(next.sailedUnder);
      return { accepted: true, state: next, real: null };
    },
  });
}

describe("a course session's level, in every state four moves deep", () => {
  it("follows its course up while the session is open, and keeps its own once it has sailed", async () => {
    expect(await walkCourse({ courseLevel: null, baselineLevel: null })).toMatchInlineSnapshot(`
      {
        "refused": 28,
        "states": 30,
        "steps": 80,
      }
    `);
  }, 60_000);

  it("follows its course down while the session is open, and keeps its own once it has sailed", async () => {
    expect(
      await walkCourse({
        courseLevel: "advanced_open_water",
        baselineLevel: "advanced_open_water",
      }),
    ).toMatchInlineSnapshot(`
      {
        "refused": 28,
        "states": 30,
        "steps": 80,
      }
    `);
  }, 60_000);
});
