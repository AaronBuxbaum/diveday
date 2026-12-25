import { and, eq, gt, isNotNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { courseTemplateSnapshot, getCourseTemplate } from "@/content/course-templates";
import { getBookingReadiness } from "@/db/boarding/readiness";
import {
  bookings,
  courseFormRecords,
  courseFormRequirements,
  courseFormVersions,
  courses,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import {
  coursesAwaitingFormText,
  getCourseBySlug,
  pagedCourses,
} from "@/features/training/courses/store";
import {
  calendarDateInTimezone,
  shiftCalendarDate,
  shiftCalendarDateMonths,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { verifyCourseFormIntegrity } from "@/lib/training/course-form-integrity";
import { pullAsOwner } from "@/test/course-template-pull";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import {
  courseFormResignImpact,
  courseUpcomingEnrollment,
  createCourseForm,
  deleteCourseForm,
  listCourseForms,
  recordCourseFormVersion,
} from "./course-forms";
import { BODY, signCourseForm } from "./course-forms.test-support";
import { getCourseFormsForBooking } from "./course-forms-enrollment";
import {
  attachStandardCourseForms,
  courseFormsAwaitingTextByCourse,
  listCourseFormRequirements,
  setCourseFormRequirements,
} from "./course-forms-requirements";
import { recordPaperCourseForm } from "./course-forms-sign";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const fileCtx = fileScopedShopContext();

/** A seeded upcoming course session with a live seat on it, and a staffer. */
async function courseContext() {
  const { db, shop } = fileCtx;
  const now = nowDate();
  const [seat] = await db
    .select({
      bookingId: bookings.id,
      personId: peopleWithRemoved.id,
      fullName: peopleWithRemoved.fullName,
      tripId: tripsWithDeleted.id,
      courseId: tripsWithDeleted.courseId,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
    .where(
      and(
        eq(bookings.shopId, shop.id),
        isNotNull(tripsWithDeleted.courseId),
        ne(bookings.status, "cancelled"),
        ne(tripsWithDeleted.status, "cancelled"),
        gt(tripsWithDeleted.startsAt, now),
      ),
    )
    .limit(1);
  if (!seat?.courseId) throw new Error("seed has no upcoming course seat");
  // An adult on file, so the guardian rule is a choice each test makes.
  await db
    .update(peopleWithRemoved)
    .set({ dateOfBirth: "1990-04-02" })
    .where(eq(peopleWithRemoved.id, seat.personId));
  await db
    .update(bookings)
    .set({ identityUnconfirmedAt: null })
    .where(eq(bookings.id, seat.bookingId));
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("demo staff missing");
  return { db, shop, seat: { ...seat, courseId: seat.courseId }, staff: staff.person, now };
}

async function requireOneForm(ctx: Awaited<ReturnType<typeof courseContext>>) {
  const form = await createCourseForm(ctx.db, {
    shopId: ctx.shop.id,
    title: "Course liability release",
    body: BODY,
    actorPersonId: ctx.staff.id,
  });
  const set = await setCourseFormRequirements(ctx.db, {
    mayNarrow: true,
    shopId: ctx.shop.id,
    courseId: ctx.seat.courseId,
    formIds: [form.id],
  });
  expect(set).toEqual({ ok: true });
  // By id: the seeded shop already holds the agency forms its templates name.
  const summary = (await listCourseForms(ctx.db, ctx.shop.id)).find((row) => row.id === form.id);
  if (!summary) throw new Error("form missing");
  return summary;
}

describe("course forms — the agency's standard forms (in-memory PGlite)", () => {
  const AGENCY_TITLE = "Agency course release";

  it("sets up the seeded Open Water course's forms by title, empty, and asks nobody to sign them", async () => {
    const { db, shop } = fileCtx;
    const openWater = await getCourseBySlug(db, shop.id, "open-water-diver");
    const template = getCourseTemplate("open-water-diver");
    if (!openWater || !template) throw new Error("seeded Open Water missing");
    const forms = await listCourseForms(db, shop.id);
    const required = await listCourseFormRequirements(db, shop.id, openWater.id);
    expect(required.map((id) => forms.find((form) => form.id === id)?.title)).toEqual(
      (template.standardForms ?? []).map((form) => form.title),
    );
    for (const id of required) {
      expect(forms.find((form) => form.id === id)?.body).toBe("");
    }
    const awaiting = await courseFormsAwaitingTextByCourse(db, shop.id, [openWater.id]);
    expect(awaiting.get(openWater.id)?.map((form) => form.formId)).toEqual(required);
  });

  it("lists the roster's courses still waiting on their wording once, shop-wide, in roster order", async () => {
    const { db, shop } = fileCtx;
    const awaiting = await coursesAwaitingFormText(db, shop.id);
    const { courses: roster } = await pagedCourses(db, shop.id, { limit: 1000 });
    const byCourse = await courseFormsAwaitingTextByCourse(
      db,
      shop.id,
      roster.map((course) => course.id),
    );
    // Every course with a form awaiting text, past the first page of the
    // roster too, and in exactly the order the roster draws them.
    expect(awaiting.map((course) => course.id)).toEqual(
      roster.filter((course) => byCourse.has(course.id)).map((course) => course.id),
    );
    expect(awaiting.length).toBeGreaterThan(1);
    expect(awaiting.map((course) => course.slug)).toContain("open-water-diver");
  });

  it("blocks no one, sends nothing and refuses a signature until the shop pastes the text in", async () => {
    const ctx = await courseContext();
    // The seat's course asks for this one form only, made the template's way.
    await setCourseFormRequirements(ctx.db, {
      mayNarrow: true,
      shopId: ctx.shop.id,
      courseId: ctx.seat.courseId,
      formIds: [],
    });
    expect(
      await attachStandardCourseForms(ctx.db, {
        shopId: ctx.shop.id,
        courseId: ctx.seat.courseId,
        titles: [AGENCY_TITLE],
      }),
    ).toEqual({ created: 1, attached: 1 });
    const form = (await listCourseForms(ctx.db, ctx.shop.id)).find(
      (row) => row.title === AGENCY_TITLE,
    );
    if (!form) throw new Error("agency form missing");

    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).not.toContain(
      "course_form_unsigned",
    );
    expect(
      (await getCourseFormsForBooking(ctx.db, ctx.shop.id, ctx.seat.bookingId))?.outstanding,
    ).toEqual([]);
    expect(
      await signCourseForm(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.seat.bookingId,
        formVersionId: form.versionId,
        signerName: ctx.seat.fullName,
        agreed: true,
      }),
    ).toMatchObject({ ok: false });
    expect(
      await recordPaperCourseForm(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.seat.bookingId,
        formId: form.id,
        recordedByPersonId: ctx.staff.id,
        paperCopyConfirmed: true,
      }),
    ).toMatchObject({ ok: false });

    // The staffer pastes the wording in: now it is asked, and owed.
    await recordCourseFormVersion(ctx.db, {
      shopId: ctx.shop.id,
      formId: form.id,
      title: form.title,
      body: BODY,
      actorPersonId: ctx.staff.id,
    });
    const after = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(after?.blockers).toContainEqual({
      code: "course_form_unsigned",
      params: { formTitle: AGENCY_TITLE },
    });
    expect(
      (await courseFormsAwaitingTextByCourse(ctx.db, ctx.shop.id, [ctx.seat.courseId])).size,
    ).toBe(0);
  });

  it("reuses a form the shop already has by title, adds only what is missing, and never reorders", async () => {
    const ctx = await courseContext();
    const own = await requireOneForm(ctx);
    const again = await attachStandardCourseForms(ctx.db, {
      shopId: ctx.shop.id,
      courseId: ctx.seat.courseId,
      titles: ["  course LIABILITY release ", AGENCY_TITLE],
    });
    expect(again).toEqual({ created: 1, attached: 1 });
    const required = await listCourseFormRequirements(ctx.db, ctx.shop.id, ctx.seat.courseId);
    expect(required[0]).toBe(own.id);
    expect(required).toHaveLength(2);
    // The shop's own text is untouched.
    const kept = (await listCourseForms(ctx.db, ctx.shop.id)).find((row) => row.id === own.id);
    expect(kept).toMatchObject({ body: BODY, version: 1 });
    // A second run is a no-op.
    expect(
      await attachStandardCourseForms(ctx.db, {
        shopId: ctx.shop.id,
        courseId: ctx.seat.courseId,
        titles: [AGENCY_TITLE],
      }),
    ).toEqual({ created: 0, attached: 0 });
  });

  it("lists forms set up in one transaction in the order the course names them", async () => {
    const ctx = await courseContext();
    const titles = ["Form Echo", "Form Alpha", "Form Delta", "Form Bravo", "Form Charlie"];
    await ctx.db.transaction((tx) =>
      attachStandardCourseForms(tx, { shopId: ctx.shop.id, courseId: ctx.seat.courseId, titles }),
    );
    const listed = (await listCourseForms(ctx.db, ctx.shop.id))
      .map((form) => form.title)
      .filter((title) => titles.includes(title));
    expect(listed).toEqual(titles);
  });

  it("writes nothing for another shop's course", async () => {
    const ctx = await courseContext();
    const other = await otherShop(ctx.db);
    expect(
      await attachStandardCourseForms(ctx.db, {
        shopId: other.shop.id,
        courseId: ctx.seat.courseId,
        titles: [AGENCY_TITLE],
      }),
    ).toEqual({ created: 0, attached: 0 });
    expect(await listCourseForms(ctx.db, other.shop.id)).toEqual([]);
    expect(
      await courseFormsAwaitingTextByCourse(ctx.db, other.shop.id, [ctx.seat.courseId]),
    ).toEqual(new Map());
  });

  /** Seeded Open Water, with an older template baseline so a sync has something to pull. */
  async function openWaterBehindItsTemplate(baselineForms: string[] | undefined) {
    const { db, shop } = fileCtx;
    const openWater = await getCourseBySlug(db, shop.id, "open-water-diver");
    const template = getCourseTemplate("open-water-diver");
    if (!openWater || !template) throw new Error("seeded Open Water missing");
    const { standardForms: _latest, ...rest } = courseTemplateSnapshot(template);
    await db
      .update(courses)
      .set({
        sourceTemplateVersion: 1,
        sourceTemplateSnapshot: {
          ...rest,
          summary: "Older words",
          ...(baselineForms ? { standardForms: baselineForms } : {}),
        },
      })
      .where(eq(courses.id, openWater.id));
    return { db, shop, openWater, template };
  }

  it("never puts back a form the shop took off, when a sync keeps the shop's edits", async () => {
    const titles = (getCourseTemplate("open-water-diver")?.standardForms ?? []).map((f) => f.title);
    const { db, shop, openWater } = await openWaterBehindItsTemplate(titles);
    await setCourseFormRequirements(db, {
      mayNarrow: true,
      shopId: shop.id,
      courseId: openWater.id,
      formIds: [],
    });

    const pulled = await pullAsOwner(db, shop.id, openWater.id, "preserve-shop-edits");

    expect(pulled.status).toBe("updated");
    expect(await listCourseFormRequirements(db, shop.id, openWater.id)).toEqual([]);
  });

  it("adds only a form new in this template version, and not one the shop already declined", async () => {
    const [first, second, ...rest] = (
      getCourseTemplate("open-water-diver")?.standardForms ?? []
    ).map((form) => form.title);
    if (!first || !second) throw new Error("Open Water names two forms");
    // The previous version named every form but the second; this one adds it.
    const { db, shop, openWater } = await openWaterBehindItsTemplate([first, ...rest]);
    const before = await listCourseFormRequirements(db, shop.id, openWater.id);
    const forms = await listCourseForms(db, shop.id);
    const firstId = forms.find((form) => form.title === first)?.id;
    const secondId = forms.find((form) => form.title === second)?.id;
    // The shop keeps the first and took the second off before the sync.
    await setCourseFormRequirements(db, {
      mayNarrow: true,
      shopId: shop.id,
      courseId: openWater.id,
      formIds: before.filter((id) => id !== secondId),
    });

    await pullAsOwner(db, shop.id, openWater.id, "preserve-shop-edits");

    // New in this version, but taken off by the shop: its soft-deleted row is the shop's no.
    expect(await listCourseFormRequirements(db, shop.id, openWater.id)).toEqual(
      before.filter((id) => id !== secondId),
    );
    expect(firstId).toBeDefined();
  });

  it("adds a form new in this template version that the course never had", async () => {
    const titles = (getCourseTemplate("open-water-diver")?.standardForms ?? []).map(
      (form) => form.title,
    );
    const [first, second, ...rest] = titles;
    if (!first || !second) throw new Error("Open Water names two forms");
    const { db, shop, openWater } = await openWaterBehindItsTemplate([first, ...rest]);
    // A course that never listed the second form at all: delete the seeded form,
    // which takes its requirement row with it, then forget that row ever was.
    const secondId = (await listCourseForms(db, shop.id)).find((form) => form.title === second)?.id;
    if (!secondId) throw new Error("seeded second form missing");
    await db.delete(courseFormRequirements).where(eq(courseFormRequirements.formId, secondId));

    await pullAsOwner(db, shop.id, openWater.id, "preserve-shop-edits");

    const required = await listCourseFormRequirements(db, shop.id, openWater.id);
    expect(required).toHaveLength(titles.length);
    expect(required).toContain(secondId);
  });
});

describe("course forms — authoring (in-memory PGlite)", () => {
  it("versions a form by insertion and writes nothing for the same words", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    expect(form.version).toBe(1);

    expect(
      await recordCourseFormVersion(ctx.db, {
        shopId: ctx.shop.id,
        formId: form.id,
        title: ` ${form.title} `,
        body: form.body,
        actorPersonId: ctx.staff.id,
      }),
    ).toEqual({ ok: true, versioned: false, marked: false });

    expect(
      await recordCourseFormVersion(ctx.db, {
        shopId: ctx.shop.id,
        formId: form.id,
        title: form.title,
        body: `${BODY} Revised.`,
        actorPersonId: ctx.staff.id,
      }),
    ).toEqual({ ok: true, versioned: true, marked: false });
    const current = (await listCourseForms(ctx.db, ctx.shop.id)).find((row) => row.id === form.id);
    expect(current).toMatchObject({ id: form.id, version: 2, body: `${BODY} Revised.` });
  });

  it("never edits, requires or deletes another shop's form", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    const other = await otherShop(ctx.db);

    expect(
      await recordCourseFormVersion(ctx.db, {
        shopId: other.shop.id,
        formId: form.id,
        title: "Hijacked",
        body: BODY,
        actorPersonId: ctx.staff.id,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await deleteCourseForm(ctx.db, { shopId: other.shop.id, formId: form.id })).toBe(false);
    expect(await listCourseForms(ctx.db, other.shop.id)).toEqual([]);

    const foreign = await createCourseForm(ctx.db, {
      shopId: other.shop.id,
      title: "Other shop form",
      body: BODY,
      actorPersonId: other.person.id,
    });
    expect(
      await setCourseFormRequirements(ctx.db, {
        mayNarrow: true,
        shopId: ctx.shop.id,
        courseId: ctx.seat.courseId,
        formIds: [form.id, foreign.id],
      }),
    ).toEqual({ ok: false, reason: "unknown_form" });
    // A course id from this shop is not one the other shop can write to.
    expect(
      await setCourseFormRequirements(ctx.db, {
        mayNarrow: true,
        shopId: other.shop.id,
        courseId: ctx.seat.courseId,
        formIds: [foreign.id],
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await listCourseFormRequirements(ctx.db, ctx.shop.id, ctx.seat.courseId)).toEqual([
      form.id,
    ]);
  });

  it("keeps the course's order, and deleting a form takes it off every course", async () => {
    const ctx = await courseContext();
    const first = await requireOneForm(ctx);
    const second = await createCourseForm(ctx.db, {
      shopId: ctx.shop.id,
      title: "Safe diving practices",
      body: BODY,
      actorPersonId: ctx.staff.id,
    });
    await setCourseFormRequirements(ctx.db, {
      mayNarrow: true,
      shopId: ctx.shop.id,
      courseId: ctx.seat.courseId,
      formIds: [second.id, first.id],
    });
    expect(await listCourseFormRequirements(ctx.db, ctx.shop.id, ctx.seat.courseId)).toEqual([
      second.id,
      first.id,
    ]);
    expect(await deleteCourseForm(ctx.db, { shopId: ctx.shop.id, formId: second.id })).toBe(true);
    expect(await listCourseFormRequirements(ctx.db, ctx.shop.id, ctx.seat.courseId)).toEqual([
      first.id,
    ]);
    const live = (await listCourseForms(ctx.db, ctx.shop.id)).map((form) => form.id);
    expect(live).toContain(first.id);
    expect(live).not.toContain(second.id);
  });
});

/** Re-time the seat's session, relative to the real clock the readers use. */
async function retime(
  ctx: Awaited<ReturnType<typeof courseContext>>,
  startDays: number,
  endDays: number,
) {
  const day = 24 * 60 * 60 * 1000;
  await ctx.db
    .update(tripsWithDeleted)
    .set({
      startsAt: new Date(ctx.now.getTime() + startDays * day),
      endsAt: new Date(ctx.now.getTime() + endDays * day),
    })
    .where(eq(tripsWithDeleted.id, ctx.seat.tripId));
}

/** Backdate a form's requirement and its first version to before the session began. */
async function requiredSinceBefore(
  ctx: Awaited<ReturnType<typeof courseContext>>,
  formId: string,
  days: number,
) {
  const at = new Date(ctx.now.getTime() - days * 24 * 60 * 60 * 1000);
  await ctx.db
    .update(courseFormRequirements)
    .set({ createdAt: at })
    .where(eq(courseFormRequirements.formId, formId));
  await ctx.db
    .update(courseFormVersions)
    .set({ createdAt: at })
    .where(eq(courseFormVersions.formId, formId));
}

/**
 * **A session that has started keeps the forms it started with** (ADR
 * 20261008-course-forms). Adversarial: the shop edits a form on day two of a
 * three-day course, adds a form mid-course, and tries to record paper after
 * the course is over.
 */
describe("course forms — mid-course edits (in-memory PGlite)", () => {
  it("keeps a signature on the version in force when a multi-day session began", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    await requiredSinceBefore(ctx, form.id, 3);
    // Day two of three: began yesterday, ends tomorrow.
    await retime(ctx, -1, 1);
    expect(
      await signCourseForm(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.seat.bookingId,
        formVersionId: form.versionId,
        signerName: ctx.seat.fullName,
        agreed: true,
      }),
    ).toMatchObject({ ok: true });
    // The shop edits the form now, mid-course.
    await recordCourseFormVersion(ctx.db, {
      shopId: ctx.shop.id,
      formId: form.id,
      title: form.title,
      body: `${BODY} Edited on day two.`,
      actorPersonId: ctx.staff.id,
    });

    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).not.toContain(
      "course_form_unsigned",
    );
    expect(
      (await getCourseFormsForBooking(ctx.db, ctx.shop.id, ctx.seat.bookingId))?.outstanding,
    ).toEqual([]);
  });

  it("still asks an unsigned student on a started session, who signs the current words", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    await requiredSinceBefore(ctx, form.id, 3);
    await retime(ctx, -1, 1);
    await recordCourseFormVersion(ctx.db, {
      shopId: ctx.shop.id,
      formId: form.id,
      title: form.title,
      body: `${BODY} Edited on day two.`,
      actorPersonId: ctx.staff.id,
    });
    const forms = await getCourseFormsForBooking(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    const [owed] = forms?.outstanding ?? [];
    expect(owed).toMatchObject({ formId: form.id, version: 2, alsoAccepted: [form.versionId] });
    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).toContain("course_form_unsigned");
  });

  it("does not ask a started session for a form added to the course after it began", async () => {
    const ctx = await courseContext();
    await retime(ctx, -1, 1);
    // Added now, a day after the session began.
    await requireOneForm(ctx);

    expect(
      (await getCourseFormsForBooking(ctx.db, ctx.shop.id, ctx.seat.bookingId))?.required,
    ).toEqual([]);
    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).not.toContain(
      "course_form_unsigned",
    );
  });

  it("refuses a paper record, and the student's own signature, once the session has ended", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    await requiredSinceBefore(ctx, form.id, 5);
    await retime(ctx, -3, -2);

    expect(
      await recordPaperCourseForm(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.seat.bookingId,
        formId: form.id,
        recordedByPersonId: ctx.staff.id,
        paperCopyConfirmed: true,
      }),
    ).toEqual({ ok: false, reason: "session_ended" });
    expect(
      await signCourseForm(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.seat.bookingId,
        formVersionId: form.versionId,
        signerName: ctx.seat.fullName,
        agreed: true,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
    expect(await ctx.db.select().from(courseFormRecords)).toEqual([]);
  });

  it("says before a save who a new version would ask again, and who an added form would ask", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    expect((await courseFormResignImpact(ctx.db, ctx.shop.id)).get(form.id)).toBeUndefined();
    await signCourseForm(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formVersionId: form.versionId,
      signerName: ctx.seat.fullName,
      agreed: true,
    });
    expect((await courseFormResignImpact(ctx.db, ctx.shop.id)).get(form.id)).toEqual({
      students: 1,
      sessions: 1,
    });
    const enrolled = await courseUpcomingEnrollment(ctx.db, ctx.shop.id, ctx.seat.courseId);
    expect(enrolled.students).toBeGreaterThanOrEqual(1);
    expect(enrolled.sessions).toBeGreaterThanOrEqual(1);
    // Once the session is under way, a new version asks it nothing.
    await retime(ctx, -1, 1);
    expect((await courseFormResignImpact(ctx.db, ctx.shop.id)).get(form.id)).toBeUndefined();
  });
});

describe("course forms — a minor's guardian, and a paper copy's own rules (in-memory PGlite)", () => {
  it("lets a guardian complete a form a minor signed before their date of birth was on file", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    await ctx.db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: null })
      .where(eq(peopleWithRemoved.id, ctx.seat.personId));
    const student = {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formVersionId: form.versionId,
      signerName: ctx.seat.fullName,
      agreed: true,
    };
    const first = await signCourseForm(ctx.db, student);
    expect(first).toMatchObject({ ok: true, alreadySigned: false });
    // The date of birth arrives after the signature: a minor, signed alone.
    await ctx.db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: "2013-03-03" })
      .where(eq(peopleWithRemoved.id, ctx.seat.personId));

    const blocked = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(blocked?.blockers).toContainEqual({
      code: "course_form_guardian_missing",
      params: { formTitle: "Course liability release" },
    });
    const owed = await getCourseFormsForBooking(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(owed?.outstanding.map((row) => row.gap)).toEqual(["guardian_missing"]);
    expect(await signCourseForm(ctx.db, student)).toEqual({
      ok: false,
      reason: "guardian_required",
    });

    const completed = await signCourseForm(ctx.db, {
      ...student,
      guardian: { name: "Rosa Guardian", relationship: "parent", agreed: true },
    });
    expect(completed).toEqual({
      ok: true,
      recordId: first.ok ? first.recordId : "",
      alreadySigned: true,
    });
    const cleared = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(cleared?.blockers.map((blocker) => blocker.code)).not.toContain(
      "course_form_guardian_missing",
    );

    // Filled once: a second guardian never overwrites the first.
    await signCourseForm(ctx.db, {
      ...student,
      guardian: { name: "Someone Later", relationship: "parent", agreed: true },
    });
    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.bookingId, ctx.seat.bookingId));
    expect(record).toMatchObject({ signedName: ctx.seat.fullName, guardianName: "Rosa Guardian" });
    // The guardian's half is inside the seal, re-minted when it was written.
    if (!record) throw new Error("record expected");
    expect(verifyCourseFormIntegrity(record)).toBe("valid");
    expect(verifyCourseFormIntegrity({ ...record, guardianName: null })).toBe("invalid");
  });

  it("refuses a paper record on a held seat, without the paper-copy tick, or dated after today", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    const paper = {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formId: form.id,
      recordedByPersonId: ctx.staff.id,
      paperCopyConfirmed: true,
    };
    expect(await recordPaperCourseForm(ctx.db, { ...paper, paperCopyConfirmed: false })).toEqual({
      ok: false,
      reason: "paper_copy_unconfirmed",
    });
    const today = calendarToday(ctx.shop.timezone);
    expect(
      await recordPaperCourseForm(ctx.db, { ...paper, signedOn: shiftCalendarDate(today, 1) }),
    ).toEqual({ ok: false, reason: "invalid_date" });
    expect(await recordPaperCourseForm(ctx.db, { ...paper, signedOn: "2026-02-30" })).toEqual({
      ok: false,
      reason: "invalid_date",
    });
    await ctx.db
      .update(bookings)
      .set({ identityUnconfirmedAt: ctx.now })
      .where(eq(bookings.id, ctx.seat.bookingId));
    expect(await recordPaperCourseForm(ctx.db, paper)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await ctx.db.select().from(courseFormRecords)).toEqual([]);
  });

  it("measures a paper copy's signer on the date written on it", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    const today = calendarToday(ctx.shop.timezone);
    // Eighteen two days ago; the paper is dated five days ago, when they were not.
    const birthday = shiftCalendarDateMonths(shiftCalendarDate(today, -2), -18 * 12);
    await ctx.db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: birthday })
      .where(eq(peopleWithRemoved.id, ctx.seat.personId));
    const paper = {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formId: form.id,
      recordedByPersonId: ctx.staff.id,
      paperCopyConfirmed: true,
      signedOn: shiftCalendarDate(today, -5),
    };
    expect(await recordPaperCourseForm(ctx.db, paper)).toEqual({
      ok: false,
      reason: "guardian_required",
    });
    expect(
      await recordPaperCourseForm(ctx.db, {
        ...paper,
        guardian: { name: "Rosa Guardian", relationship: "parent" },
      }),
    ).toMatchObject({ ok: true });
    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.bookingId, ctx.seat.bookingId));
    expect(record?.paperSignedOn).toBe(paper.signedOn);
    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).not.toContain(
      "course_form_guardian_missing",
    );
  });
});

function calendarToday(timezone: string) {
  return calendarDateInTimezone(nowDate(), timezone);
}
