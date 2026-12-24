import { and, eq, gt, isNotNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { bookings, courseFormRecords, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import { createCourseForm, listCourseForms, recordCourseFormVersion } from "./course-forms";
import { BODY, signCourseForm } from "./course-forms.test-support";
import { getCourseFormsForBooking } from "./course-forms-enrollment";
import { setCourseFormRequirements } from "./course-forms-requirements";
import { recordPaperCourseForm } from "./course-forms-sign";

const fileCtx = fileScopedShopContext();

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
  const summary = (await listCourseForms(ctx.db, ctx.shop.id)).find((row) => row.id === form.id);
  if (!summary) throw new Error("form missing");
  return summary;
}

describe("course forms — signing and readiness (in-memory PGlite)", () => {
  it("blocks the student until they sign, then clears; booking admission is untouched", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);

    const before = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(before?.blockers).toContainEqual({
      code: "course_form_unsigned",
      params: { formTitle: "Course liability release" },
    });
    const owed = await getCourseFormsForBooking(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(owed?.outstanding.map((row) => row.formId)).toEqual([form.id]);

    const signed = await signCourseForm(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formVersionId: form.versionId,
      signerName: ctx.seat.fullName,
      agreed: true,
    });
    expect(signed).toMatchObject({ ok: true, alreadySigned: false });

    const after = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(after?.blockers.map((blocker) => blocker.code)).not.toContain("course_form_unsigned");
    expect(
      (await getCourseFormsForBooking(ctx.db, ctx.shop.id, ctx.seat.bookingId))?.outstanding,
    ).toEqual([]);

    // A double submit settles on the first record.
    const again = await signCourseForm(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formVersionId: form.versionId,
      signerName: ctx.seat.fullName,
      agreed: true,
    });
    expect(again).toEqual({
      ok: true,
      recordId: signed.ok ? signed.recordId : "",
      alreadySigned: true,
    });
  });

  it("snapshots the words signed, and a new version is owed again", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    await signCourseForm(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formVersionId: form.versionId,
      signerName: ctx.seat.fullName,
      agreed: true,
    });
    await recordCourseFormVersion(ctx.db, {
      shopId: ctx.shop.id,
      formId: form.id,
      title: form.title,
      body: `${BODY} Second version.`,
      actorPersonId: ctx.staff.id,
    });
    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.bookingId, ctx.seat.bookingId));
    expect(record).toMatchObject({
      formVersion: 1,
      formBody: BODY,
      signatureMethod: "typed_consent",
    });

    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).toContain("course_form_unsigned");

    // The page that still shows version 1 cannot sign it now.
    expect(
      await signCourseForm(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.seat.bookingId,
        formVersionId: form.versionId,
        signerName: ctx.seat.fullName,
        agreed: true,
      }),
    ).toEqual({ ok: false, reason: "version_changed" });
  });

  it("refuses a name that is not the student's, an unticked box, and another shop's bearer", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    const base = {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formVersionId: form.versionId,
      signerName: ctx.seat.fullName,
      agreed: true,
    };
    expect(await signCourseForm(ctx.db, { ...base, signerName: "Somebody Else" })).toEqual({
      ok: false,
      reason: "name_mismatch",
    });
    expect(await signCourseForm(ctx.db, { ...base, agreed: false })).toEqual({
      ok: false,
      reason: "invalid_signature",
    });
    const other = await otherShop(ctx.db);
    expect(await signCourseForm(ctx.db, { ...base, shopId: other.shop.id })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await ctx.db.select().from(courseFormRecords)).toEqual([]);
  });

  it("refuses a held seat (H-20260724-one-person-per-email): the link holder may not be the student on file", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    await ctx.db
      .update(bookings)
      .set({ identityUnconfirmedAt: ctx.now })
      .where(eq(bookings.id, ctx.seat.bookingId));
    expect(
      await signCourseForm(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.seat.bookingId,
        formVersionId: form.versionId,
        signerName: ctx.seat.fullName,
        agreed: true,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });

  it("asks a minor's guardian to sign too, and refuses the student signing as their own guardian", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    await ctx.db
      .update(peopleWithRemoved)
      .set({ dateOfBirth: "2013-03-03" })
      .where(eq(peopleWithRemoved.id, ctx.seat.personId));
    const base = {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formVersionId: form.versionId,
      signerName: ctx.seat.fullName,
      agreed: true,
    };
    expect(await signCourseForm(ctx.db, base)).toEqual({ ok: false, reason: "guardian_required" });
    expect(
      await signCourseForm(ctx.db, {
        ...base,
        guardian: { name: ctx.seat.fullName, relationship: "parent", agreed: true },
      }),
    ).toEqual({ ok: false, reason: "guardian_invalid" });
    expect(
      await signCourseForm(ctx.db, {
        ...base,
        guardian: { name: "Rosa Guardian", relationship: "aunt", agreed: true },
      }),
    ).toEqual({ ok: false, reason: "guardian_invalid" });
    const signed = await signCourseForm(ctx.db, {
      ...base,
      guardian: { name: "Rosa Guardian", relationship: "parent", agreed: true },
    });
    expect(signed).toMatchObject({ ok: true });
    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).not.toContain(
      "course_form_unsigned",
    );
  });

  it("records a paper copy under the staffer's name, and refuses a non-staff recorder", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    expect(
      await recordPaperCourseForm(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.seat.bookingId,
        formId: form.id,
        recordedByPersonId: ctx.seat.personId,
        paperCopyConfirmed: true,
      }),
    ).toEqual({ ok: false, reason: "staff_not_found" });

    const outcome = await recordPaperCourseForm(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formId: form.id,
      recordedByPersonId: ctx.staff.id,
      paperCopyConfirmed: true,
    });
    expect(outcome).toMatchObject({ ok: true, alreadySigned: false });
    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.bookingId, ctx.seat.bookingId));
    expect(record).toMatchObject({
      signatureMethod: "in_person_attested",
      recordedByPersonId: ctx.staff.id,
      signedName: ctx.seat.fullName,
    });
    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).not.toContain(
      "course_form_unsigned",
    );
  });

  it("refuses a paper record from a staffer of another shop", async () => {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    const other = await otherShop(ctx.db);
    expect(
      await recordPaperCourseForm(ctx.db, {
        shopId: other.shop.id,
        bookingId: ctx.seat.bookingId,
        formId: form.id,
        recordedByPersonId: ctx.staff.id,
        paperCopyConfirmed: true,
      }),
    ).toEqual({ ok: false, reason: "staff_not_found" });
  });
});
