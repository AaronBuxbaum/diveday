import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/db/client";
import {
  activityEvents,
  bookings,
  courseFormRecords,
  courseFormRequirements,
  courseForms,
  courseFormVersions,
  peopleWithRemoved,
  tripAssignments,
  tripsWithDeleted,
} from "@/db/schema";
import { anonymizeDiver } from "@/features/records/anonymize";
import { verifyCourseFormIntegrity } from "@/lib/training/course-form-integrity";
import { fileScopedShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import {
  insertPerson,
  insertRoles,
  insertShop,
  insertTrip,
  insertTripAssignment,
} from "@/test/rows";
import { type CharterContext, charterContext, HOUR, markSeat } from "@/test/training-mark-context";
import {
  courseFormResignImpact,
  createCourseForm,
  recordCourseFormVersion,
  refileCourseFormRecords,
} from "./course-forms";
import { BODY, signCourseForm } from "./course-forms.test-support";
import { getCourseFormsForBooking } from "./course-forms-enrollment";
import {
  attachStandardCourseForms,
  courseFormsAwaitingTextByCourse,
  listCourseFormAgeBounds,
  requiredCourseFormsForTrips,
  setCourseFormRequirements,
} from "./course-forms-requirements";
import { lockCourseFormSeatRows, recordPaperCourseForm } from "./course-forms-sign";

const fileCtx = fileScopedShopContext();

const paperFor = (setup: CharterContext) => ({
  shopId: setup.shop.id,
  bookingId: setup.course.bookingId,
  formId: setup.form.id,
  recordedByPersonId: setup.owner,
  paperCopyConfirmed: true,
});

const setStudent = (setup: CharterContext, set: Partial<typeof peopleWithRemoved.$inferInsert>) =>
  setup.db
    .update(peopleWithRemoved)
    .set(set)
    .where(eq(peopleWithRemoved.id, setup.course.personId));

async function onlyRecord(db: DbExecutor) {
  const records = await db.select().from(courseFormRecords);
  const [record] = records;
  if (!record || records.length > 1) throw new Error(`expected one record, got ${records.length}`);
  return record;
}

describe("a course session that has started", () => {
  async function startedSession() {
    const setup = await charterContext(fileCtx);
    const start = setup.course.startsAt;
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
    await setup.db
      .update(courseFormRequirements)
      .set({ createdAt: at(-4) })
      .where(eq(courseFormRequirements.formId, setup.form.id));
    const versionAt = (version: number, set: { createdAt: Date; body?: string }) =>
      setup.db
        .update(courseFormVersions)
        .set(set)
        .where(
          and(
            eq(courseFormVersions.formId, setup.form.id),
            eq(courseFormVersions.version, version),
          ),
        );
    const rewrite = (body: string) =>
      recordCourseFormVersion(setup.db, {
        shopId: setup.shop.id,
        formId: setup.form.id,
        title: setup.form.title,
        body,
        actorPersonId: setup.owner,
      });
    const asked = async () =>
      (
        await requiredCourseFormsForTrips(setup.db, setup.shop.id, [setup.course.tripId], at(1))
      ).get(setup.course.tripId);
    return { ...setup, at, versionAt, rewrite, asked };
  }

  it("never asks for a form whose words all came after the start", async () => {
    const { at, versionAt, asked, form } = await startedSession();
    await versionAt(1, { createdAt: at(-3) });
    expect((await asked())?.map((row) => row.versionId)).toEqual([form.versionId]);
    await versionAt(1, { createdAt: at(0.5) });
    expect(await asked()).toBeUndefined();
  });

  it("never asks for a form that had no words yet at the start", async () => {
    const { at, versionAt, rewrite, asked } = await startedSession();
    await versionAt(1, { createdAt: at(-3), body: "" });
    await rewrite("Words pasted during the dive.");
    await versionAt(2, { createdAt: at(0.5) });
    expect(await asked()).toBeUndefined();
  });

  it("keeps asking for the words in force at the start once they are blanked", async () => {
    const { at, versionAt, rewrite, asked, form } = await startedSession();
    await versionAt(1, { createdAt: at(-3) });
    await rewrite("");
    await versionAt(2, { createdAt: at(0.5) });
    const required = await asked();
    expect(required).toMatchObject([{ versionId: form.versionId, version: 1 }]);
    expect(required?.[0]).not.toHaveProperty("alsoAccepted");
  });
});

describe("the forms a course lists", () => {
  it("puts no template age on the shop's medical statement of the same title", async () => {
    const setup = await charterContext(fileCtx);
    const { db, shop, course } = setup;
    const medical = await createCourseForm(db, {
      shopId: shop.id,
      title: "Youth health statement",
      body: BODY,
      actorPersonId: setup.owner,
      medicalScreening: true,
    });
    const attach = (title: string) =>
      attachStandardCourseForms(db, {
        shopId: shop.id,
        courseId: course.courseId,
        titles: [title],
        maxAgeByTitle: new Map([[title, 11]]),
      });
    expect(await attach("Youth health statement")).toEqual({ created: 0, attached: 1 });
    await attach("Youth liability statement");
    const bounds = await listCourseFormAgeBounds(db, shop.id, course.courseId);
    expect(bounds.has(medical.id)).toBe(false);
    expect([...bounds.values()]).toContain(11);
  });

  it("reads nothing for no courses, and re-asks nobody at a shop with no forms", async () => {
    const { db, shop } = fileCtx;
    expect(await courseFormsAwaitingTextByCourse(db, shop.id, [])).toEqual(new Map());
    const bare = await insertShop(db);
    expect(await courseFormResignImpact(db, bare.id)).toEqual(new Map());
  });

  it("still names a staffer since removed on the line about the medical marker", async () => {
    const setup = await charterContext(fileCtx);
    const removed = await insertPerson(setup.db, setup.shop.id, {
      fullName: "Removed Manager",
      deletedAt: setup.now,
    });
    await recordCourseFormVersion(setup.db, {
      shopId: setup.shop.id,
      formId: setup.form.id,
      title: setup.form.title,
      body: setup.form.body,
      actorPersonId: removed.id,
      medicalScreening: true,
    });
    const lines = await setup.db
      .select({ params: activityEvents.params })
      .from(activityEvents)
      .where(eq(activityEvents.actorPersonId, removed.id));
    expect(lines).toMatchObject([{ params: { actor: "Removed Manager", marked: "yes" } }]);
  });
});

describe("the instructors a form names", () => {
  it("takes the session's role first, and the person's own only when the session gives none", async () => {
    const setup = await charterContext(fileCtx);
    const { db, shop, course } = setup;
    await db.delete(tripAssignments).where(eq(tripAssignments.tripId, course.tripId));
    const assign = async (
      fullName: string,
      role: "instructor" | "captain",
      tripRole: "instructor" | "captain" | null,
    ) => {
      const person = await insertPerson(db, shop.id, { fullName });
      await insertRoles(db, person.id, role);
      await insertTripAssignment(
        db,
        { shopId: shop.id, tripId: course.tripId, personId: person.id },
        { tripRole },
      );
    };
    await assign("Ana Teaches", "instructor", null);
    await assign("Bo Drives", "captain", null);
    await assign("Cy Drives Today", "instructor", "captain");
    await assign("Di Teaches Today", "captain", "instructor");
    const page = await getCourseFormsForBooking(db, shop.id, course.bookingId);
    expect(page?.enrollment.context.instructorNames).toBe("Ana Teaches, Di Teaches Today");
  });
});

describe("a training mark whose enrollment moves as it is read", () => {
  const ENROLLMENT_READ = /"minor_declared_at".*inner join "shops"/;

  it.each(["canceled", "somebody else's", "off the course"])("opens no form: %s", async (how) => {
    const setup = await charterContext(fileCtx);
    const { db, shop, seat, course } = setup;
    await markSeat(setup);
    expect(await getCourseFormsForBooking(db, shop.id, seat.id)).not.toBeNull();
    const other = await insertPerson(db, shop.id, { fullName: "Somebody Else" });
    const move = (executor: DbExecutor) =>
      how === "off the course"
        ? executor
            .update(tripsWithDeleted)
            .set({ courseId: null, plannedDives: 1 })
            .where(eq(tripsWithDeleted.id, course.tripId))
        : executor
            .update(bookings)
            .set(how === "canceled" ? { status: "cancelled" } : { personId: other.id })
            .where(eq(bookings.id, course.bookingId));
    const racing = withRacingStatement(db, ENROLLMENT_READ, move, 2);
    expect(await getCourseFormsForBooking(racing, shop.id, seat.id)).toBeNull();
  });

  it("locks nothing when the marked seat itself went to somebody else before the lock", async () => {
    const setup = await charterContext(fileCtx);
    const { db, shop, seat } = setup;
    await markSeat(setup);
    const other = await insertPerson(db, shop.id, { fullName: "Somebody Else" });
    const racing = withRacingStatement(db, /from "trips".* for no key update/, (executor) =>
      executor.update(bookings).set({ personId: other.id }).where(eq(bookings.id, seat.id)),
    );
    expect(await lockCourseFormSeatRows(racing, shop.id, seat.id)).toBeNull();
  });

  it.each(["trip", "person"])("locks nothing when its %s changed before the lock", async (what) => {
    const setup = await charterContext(fileCtx);
    const { db, shop, seat, course } = setup;
    const elsewhere = await insertTrip(db, shop.id);
    await markSeat(setup);
    expect(await lockCourseFormSeatRows(db, shop.id, seat.id)).toEqual({
      enrollmentId: course.bookingId,
      personId: course.personId,
    });
    const other = await insertPerson(db, shop.id, { fullName: "Somebody Else" });
    const racing = withRacingStatement(db, /from "trips".* for no key update/, (executor) =>
      executor
        .update(bookings)
        .set(what === "trip" ? { tripId: elsewhere.id } : { personId: other.id })
        .where(eq(bookings.id, course.bookingId)),
    );
    expect(await lockCourseFormSeatRows(racing, shop.id, seat.id)).toBeNull();
  });
});

describe("a form the course changes while a student signs it", () => {
  it.each([
    ["the course drops it", /from "courses".* for share/, "dropped"],
    ["it is deleted", /from "course_forms".* for share/, "deleted"],
  ])("takes no signature once %s", async (_, lock, how) => {
    const setup = await charterContext(fileCtx);
    const { db, shop, course, form } = setup;
    const racing = withRacingStatement(db, lock, (executor) =>
      how === "dropped"
        ? executor.delete(courseFormRequirements).where(eq(courseFormRequirements.formId, form.id))
        : executor
            .update(courseForms)
            .set({ deletedAt: setup.now })
            .where(eq(courseForms.id, form.id)),
    );
    const signed = await signCourseForm(racing, {
      shopId: shop.id,
      bookingId: course.bookingId,
      formVersionId: form.versionId,
      signerName: course.fullName,
      agreed: true,
    });
    expect(signed).toEqual({ ok: false, reason: "version_changed" });
    expect(await db.select().from(courseFormRecords)).toEqual([]);
  });
});

describe("a paper course form", () => {
  it("is refused for a name too short to be a signature", async () => {
    const setup = await charterContext(fileCtx);
    await setStudent(setup, { fullName: "X" });
    expect(await recordPaperCourseForm(setup.db, paperFor(setup))).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
    expect(await setup.db.select().from(courseFormRecords)).toEqual([]);
  });

  it("takes a minor's guardian only with a name, a known relationship and two people signing", async () => {
    const setup = await charterContext(fileCtx);
    await setStudent(setup, { dateOfBirth: "2013-03-03" });
    const record = (guardian: { name: string; relationship: string; namesakeAttested?: boolean }) =>
      recordPaperCourseForm(setup.db, { ...paperFor(setup), guardian });
    const invalid = { ok: false, reason: "guardian_invalid" };
    expect(await record({ name: " ", relationship: "parent" })).toEqual(invalid);
    expect(await record({ name: "Rosa Guardian", relationship: "aunt" })).toEqual(invalid);
    const namesake = { name: setup.course.fullName, relationship: "parent" };
    expect(await record(namesake)).toEqual({ ok: false, reason: "guardian_name_matches_diver" });
    expect(await setup.db.select().from(courseFormRecords)).toEqual([]);

    expect(await record({ ...namesake, namesakeAttested: true })).toMatchObject({ ok: true });
    const stored = await onlyRecord(setup.db);
    expect(stored).toMatchObject({
      guardianName: setup.course.fullName,
      guardianSignatureMethod: "in_person_attested_namesake",
    });
    expect(verifyCourseFormIntegrity(stored)).toBe("valid");
  });
});

describe("a signed record written to again", () => {
  async function signedAlone() {
    const setup = await charterContext(fileCtx);
    const student = {
      shopId: setup.shop.id,
      bookingId: setup.course.bookingId,
      formVersionId: setup.form.versionId,
      signerName: setup.course.fullName,
      agreed: true,
    };
    expect(await signCourseForm(setup.db, student)).toMatchObject({ ok: true });
    return { ...setup, student };
  }

  it("takes the guardian's half without re-sealing a record edited before it", async () => {
    const { student, ...setup } = await signedAlone();
    await setup.db.update(courseFormRecords).set({ formTitle: "Edited after signing" });
    await setStudent(setup, { dateOfBirth: "2013-03-03" });
    expect(
      await signCourseForm(setup.db, {
        ...student,
        guardian: { name: "Rosa Guardian", relationship: "parent", agreed: true },
      }),
    ).toMatchObject({ ok: true, alreadySigned: true });
    const record = await onlyRecord(setup.db);
    expect(record.guardianName).toBe("Rosa Guardian");
    expect(verifyCourseFormIntegrity(record)).toBe("invalid");
  });

  it("keeps an erased record's own seal when it is refiled", async () => {
    const setup = await signedAlone();
    const erased = await anonymizeDiver(setup.db, {
      shopId: setup.shop.id,
      personId: setup.course.personId,
      actorPersonId: setup.owner,
    });
    expect(erased.ok).toBe(true);
    const survivor = await insertPerson(setup.db, setup.shop.id, { fullName: "Survivor" });
    await refileCourseFormRecords(setup.db, {
      shopId: setup.shop.id,
      fromPersonId: setup.course.personId,
      toPersonId: survivor.id,
    });
    const record = await onlyRecord(setup.db);
    expect(record).toMatchObject({ personId: survivor.id, integrityVersion: 2, signedName: null });
    expect(verifyCourseFormIntegrity(record)).toBe("valid");
  });
});

describe("setting a course's forms", () => {
  it("asks everyone again once the age is taken off", async () => {
    const setup = await charterContext(fileCtx);
    const { db, shop, course, form } = setup;
    const save = (...ages: [string, number][]) =>
      setCourseFormRequirements(db, {
        mayNarrow: true,
        shopId: shop.id,
        courseId: course.courseId,
        formIds: [form.id],
        maxAgeYears: new Map(ages),
      });
    expect(await save([form.id, 12])).toEqual({ ok: true });
    expect(await listCourseFormAgeBounds(db, shop.id, course.courseId)).toEqual(
      new Map([[form.id, 12]]),
    );
    expect(await save()).toEqual({ ok: true });
    expect(await listCourseFormAgeBounds(db, shop.id, course.courseId)).toEqual(new Map());
  });
});
