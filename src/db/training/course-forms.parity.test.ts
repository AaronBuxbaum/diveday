import { and, eq, gt, isNotNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { loadDiverExportBundleInput, loadShopExportBundleInput } from "@/db/export";
import { getDiverMergePreview, mergeDiverRecords } from "@/db/people/diver-merge";
import {
  bookings,
  courseFormRecords,
  peopleWithRemoved,
  personRoles,
  tripsWithDeleted,
} from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { anonymizeDiver } from "@/features/records/anonymize";
import { nowDate } from "@/lib/time/clock";
import { verifyCourseFormIntegrity } from "@/lib/training/course-form-integrity";
import { fileScopedShopContext } from "@/test/db";
import { createCourseForm, listCourseForms, setCourseFormRequirements } from "./course-forms";
import { BODY, signCourseForm } from "./course-forms.test-support";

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

/**
 * **A signed course form travels with the release's own rules** (ADR
 * 20261008-course-forms): it is in the diver's export and the shop's, its
 * names go when the diver is erased, and it follows the diver into the record
 * a merge keeps.
 */
describe("course forms — export, erasure and merge parity (in-memory PGlite)", () => {
  async function signedSeat() {
    const ctx = await courseContext();
    const form = await requireOneForm(ctx);
    const signed = await signCourseForm(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.seat.bookingId,
      formVersionId: form.versionId,
      signerName: ctx.seat.fullName,
      agreed: true,
    });
    if (!signed.ok) throw new Error(`sign failed: ${signed.reason}`);
    const [owner] = await ctx.db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, ctx.shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    if (!owner) throw new Error("expected the seeded owner");
    return { ...ctx, form, recordId: signed.recordId, owner };
  }

  it("is in the diver's export with the words they signed, and in the shop's", async () => {
    const ctx = await signedSeat();

    const diver = await loadDiverExportBundleInput(ctx.db, ctx.shop.id, ctx.seat.personId);
    const diverFile = diver?.tables.find((table) => table.file === "course_form_records.csv");
    expect(diverFile?.rows).toHaveLength(1);
    expect(diverFile?.rows[0]).toEqual(
      expect.arrayContaining(["Course liability release", ctx.seat.fullName, BODY]),
    );

    const shop = await loadShopExportBundleInput(ctx.db, ctx.shop.id);
    const shopFile = shop?.tables.find((table) => table.file === "course_form_records.csv");
    expect(shopFile?.rows.map((row) => row[0])).toContain(ctx.recordId);
    const versions = shop?.tables.find((table) => table.file === "course_form_versions.csv");
    expect(versions?.rows.map((row) => row[1])).toContain(ctx.form.id);
  });

  it("seals the signed record, reads an edit made after as invalid, and says so on export (issue #2266)", async () => {
    const ctx = await signedSeat();
    const stored = async () => {
      const [row] = await ctx.db
        .select()
        .from(courseFormRecords)
        .where(eq(courseFormRecords.id, ctx.recordId));
      if (!row) throw new Error("record expected");
      return row;
    };
    const exportedCheck = async () => {
      const shop = await loadShopExportBundleInput(ctx.db, ctx.shop.id);
      const file = shop?.tables.find((table) => table.file === "course_form_records.csv");
      const column = file?.header.indexOf("integrity_check") ?? -1;
      expect(column).toBeGreaterThan(-1);
      return file?.rows.find((row) => row[0] === ctx.recordId)?.[column];
    };

    const sealed = await stored();
    expect(sealed.integrityVersion).toBe(1);
    expect(sealed.integrityHash).toMatch(/^hmac-sha256:default:[0-9a-f]{64}$/);
    expect(verifyCourseFormIntegrity(sealed)).toBe("valid");
    expect(await exportedCheck()).toBe("valid");

    // Somebody with write access swaps the words after the fact.
    await ctx.db
      .update(courseFormRecords)
      .set({ formBody: `${BODY} And the shop may keep the deposit.` })
      .where(eq(courseFormRecords.id, ctx.recordId));
    expect(verifyCourseFormIntegrity(await stored())).toBe("invalid");
    expect(await exportedCheck()).toBe("invalid");

    // And a quiet change of when, or by whom, is caught the same way.
    await ctx.db
      .update(courseFormRecords)
      .set({ formBody: BODY, signedName: "Someone Else" })
      .where(eq(courseFormRecords.id, ctx.recordId));
    expect(verifyCourseFormIntegrity(await stored())).toBe("invalid");
    await ctx.db
      .update(courseFormRecords)
      .set({ signedName: sealed.signedName, signedAt: new Date(sealed.signedAt.getTime() - 1000) })
      .where(eq(courseFormRecords.id, ctx.recordId));
    expect(verifyCourseFormIntegrity(await stored())).toBe("invalid");
    await ctx.db
      .update(courseFormRecords)
      .set({ signedAt: sealed.signedAt })
      .where(eq(courseFormRecords.id, ctx.recordId));
    expect(verifyCourseFormIntegrity(await stored())).toBe("valid");

    // A seal with no hash, or a version this build does not know, is never "valid".
    await ctx.db
      .update(courseFormRecords)
      .set({ integrityVersion: 9 })
      .where(eq(courseFormRecords.id, ctx.recordId));
    expect(verifyCourseFormIntegrity(await stored())).toBe("invalid");
    await expect(
      ctx.db
        .update(courseFormRecords)
        .set({ integrityHash: null })
        .where(eq(courseFormRecords.id, ctx.recordId)),
    ).rejects.toThrow();
  });

  it("re-seals an erased record as version 2 (issue #2266)", async () => {
    const ctx = await signedSeat();
    const erased = await anonymizeDiver(ctx.db, {
      shopId: ctx.shop.id,
      personId: ctx.seat.personId,
      actorPersonId: ctx.owner.id,
    });
    expect(erased.ok).toBe(true);
    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.id, ctx.recordId));
    if (!record) throw new Error("record expected");
    expect(record.integrityVersion).toBe(2);
    expect(verifyCourseFormIntegrity(record)).toBe("valid");
    // A name put back on an erased record is not the record that was sealed.
    expect(verifyCourseFormIntegrity({ ...record, signedName: ctx.seat.fullName })).toBe("invalid");
  });

  // Its own seat: an erased diver holds no link left to sign with.
  it("keeps a record edited before the erasure invalid through it (issue #2266)", async () => {
    const tampered = await signedSeat();
    await tampered.db
      .update(courseFormRecords)
      .set({ formTitle: "Something else" })
      .where(eq(courseFormRecords.id, tampered.recordId));
    expect(
      (
        await anonymizeDiver(tampered.db, {
          shopId: tampered.shop.id,
          personId: tampered.seat.personId,
          actorPersonId: tampered.owner.id,
        })
      ).ok,
    ).toBe(true);
    const [after] = await tampered.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.id, tampered.recordId));
    if (!after) throw new Error("record expected");
    expect(after.integrityVersion).toBe(1);
    expect(verifyCourseFormIntegrity(after)).toBe("invalid");
  });

  it("never launders a tampered record through a merge (issue #2266)", async () => {
    const ctx = await signedSeat();
    await ctx.db
      .update(courseFormRecords)
      .set({ formTitle: "Something else" })
      .where(eq(courseFormRecords.id, ctx.recordId));
    const [survivor] = await ctx.db
      .insert(peopleWithRemoved)
      .values({ shopId: ctx.shop.id, fullName: ctx.seat.fullName, dateOfBirth: "1990-04-02" })
      .returning();
    if (!survivor) throw new Error("survivor insert failed");
    await ctx.db.insert(personRoles).values({ personId: survivor.id, role: "diver" });
    const preview = await getDiverMergePreview(ctx.db, {
      shopId: ctx.shop.id,
      personId: ctx.seat.personId,
      survivorId: survivor.id,
    });
    const merged = await mergeDiverRecords({
      db: ctx.db,
      shopId: ctx.shop.id,
      personId: ctx.seat.personId,
      survivorId: survivor.id,
      actorPersonId: ctx.owner.id,
      acknowledged: preview?.acknowledgement,
    });
    expect(merged.ok).toBe(true);
    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.id, ctx.recordId));
    if (!record) throw new Error("record expected");
    expect(record.personId).toBe(survivor.id);
    expect(verifyCourseFormIntegrity(record)).toBe("invalid");
  });

  it("loses the signer's name on erasure and keeps the fact of the signature", async () => {
    const ctx = await signedSeat();

    const erased = await anonymizeDiver(ctx.db, {
      shopId: ctx.shop.id,
      personId: ctx.seat.personId,
      actorPersonId: ctx.owner.id,
    });
    expect(erased.ok).toBe(true);

    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.id, ctx.recordId));
    expect(record).toMatchObject({
      signedName: null,
      guardianName: null,
      anonymizedByPersonId: ctx.owner.id,
      formVersion: 1,
      signatureMethod: "typed_consent",
    });
    expect(record?.anonymizedAt).toBeInstanceOf(Date);
    expect(record?.signedAt).toBeInstanceOf(Date);
  });

  it("follows the diver into the record a merge keeps", async () => {
    const ctx = await signedSeat();
    const [survivor] = await ctx.db
      .insert(peopleWithRemoved)
      // The same name and date as the seat's diver (`courseContext` sets
      // 1990-04-02), so the merge asks for no "two people" acknowledgement.
      .values({ shopId: ctx.shop.id, fullName: ctx.seat.fullName, dateOfBirth: "1990-04-02" })
      .returning();
    if (!survivor) throw new Error("survivor insert failed");
    await ctx.db.insert(personRoles).values({ personId: survivor.id, role: "diver" });

    const preview = await getDiverMergePreview(ctx.db, {
      shopId: ctx.shop.id,
      personId: ctx.seat.personId,
      survivorId: survivor.id,
    });
    const merged = await mergeDiverRecords({
      db: ctx.db,
      shopId: ctx.shop.id,
      personId: ctx.seat.personId,
      survivorId: survivor.id,
      actorPersonId: ctx.owner.id,
      acknowledged: preview?.acknowledgement,
    });
    expect(merged.ok ? merged.survivorId : merged.reason).toBe(survivor.id);

    const [record] = await ctx.db
      .select()
      .from(courseFormRecords)
      .where(eq(courseFormRecords.id, ctx.recordId));
    expect(record?.personId).toBe(survivor.id);
    // `person_id` is inside the seal, and the merge re-sealed the record over
    // the diver it now belongs to; a bare repoint would not.
    if (!record) throw new Error("record expected");
    expect(verifyCourseFormIntegrity(record)).toBe("valid");
    expect(verifyCourseFormIntegrity({ ...record, personId: ctx.seat.personId })).toBe("invalid");
    // Still satisfied: the booking and the record moved together.
    const readiness = await getBookingReadiness(ctx.db, ctx.shop.id, ctx.seat.bookingId);
    expect(readiness?.blockers.map((blocker) => blocker.code)).not.toContain(
      "course_form_unsigned",
    );
  });
});
