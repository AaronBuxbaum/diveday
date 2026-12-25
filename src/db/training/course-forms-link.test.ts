import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { revokeBookingCapabilities } from "@/db/bookings/booking-capability-lifecycle";
import { courseFormRecords, peopleWithRemoved } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { type CharterContext, charterContext, markSeat } from "@/test/training-mark-context";
import { getCourseFormsForBooking, verifyCourseFormsLink } from "./course-forms-enrollment";
import { courseFormDisplayDigest, signCourseFormForLink } from "./course-forms-sign";

const ctx = fileScopedShopContext();

/** The course seat's own forms link and the digest of the words its page shows. */
async function courseSeatSigning(setup: CharterContext) {
  const bookingId = setup.course.bookingId;
  const issued = await issueBookingCapability(setup.db, {
    shopId: setup.shop.id,
    bookingId,
    purpose: "course_forms",
  });
  const page = await getCourseFormsForBooking(setup.db, setup.shop.id, bookingId);
  const displayed = page?.outstanding[0];
  if (!issued || !page || !displayed) throw new Error("course seat's forms page missing");
  return {
    shopId: setup.shop.id,
    bookingId,
    token: issued.token,
    formVersionId: displayed.versionId,
    displayedDigest: courseFormDisplayDigest({
      shopId: setup.shop.id,
      bookingId,
      formVersionId: displayed.versionId,
      body: displayed.body,
      context: page.enrollment.context,
    }),
    signerName: setup.course.fullName,
    agreed: true,
  };
}

const recordsFor = (setup: CharterContext) =>
  setup.db
    .select({ id: courseFormRecords.id })
    .from(courseFormRecords)
    .where(eq(courseFormRecords.personId, setup.course.personId));

describe("course forms link authorization at signing", () => {
  it("refuses a token revoked after the page verified it", async () => {
    const setup = await charterContext(ctx);
    await markSeat(setup);
    const issued = await issueBookingCapability(setup.db, {
      shopId: setup.shop.id,
      bookingId: setup.seat.id,
      purpose: "course_forms",
    });
    if (!issued) throw new Error("capability missing");
    const link = await verifyCourseFormsLink(setup.db, issued.token);
    if (!link) throw new Error("capability did not verify");
    await revokeBookingCapabilities(setup.db, { shopId: setup.shop.id, bookingId: setup.seat.id });
    expect(
      await signCourseFormForLink(setup.db, {
        ...link,
        token: issued.token,
        displayedDigest: "",
        formVersionId: setup.form.versionId,
        signerName: setup.course.fullName,
        agreed: true,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
  it("refuses an empty bearer instead of falling through to trusted signing", async () => {
    const setup = await charterContext(ctx);
    await markSeat(setup);
    expect(
      await signCourseFormForLink(setup.db, {
        shopId: setup.shop.id,
        bookingId: setup.seat.id,
        token: "",
        displayedDigest: "",
        formVersionId: setup.form.versionId,
        signerName: setup.course.fullName,
        agreed: true,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
  it("accepts only the clicked seat's forms or readiness capability", async () => {
    const setup = await charterContext(ctx);
    await markSeat(setup);
    const forms = await issueBookingCapability(setup.db, {
      shopId: setup.shop.id,
      bookingId: setup.seat.id,
      purpose: "course_forms",
    });
    const ready = await issueBookingCapability(setup.db, {
      shopId: setup.shop.id,
      bookingId: setup.seat.id,
      purpose: "readiness",
    });
    const otherPurpose = await issueBookingCapability(setup.db, {
      shopId: setup.shop.id,
      bookingId: setup.seat.id,
      purpose: "confirm",
    });
    const otherSeat = await issueBookingCapability(setup.db, {
      shopId: setup.shop.id,
      bookingId: setup.course.bookingId,
      purpose: "course_forms",
    });
    if (!forms || !ready || !otherPurpose || !otherSeat) throw new Error("capabilities missing");
    const page = await getCourseFormsForBooking(setup.db, setup.shop.id, setup.seat.id);
    const displayed = page?.outstanding[0];
    if (!page || !displayed) throw new Error("displayed form missing");
    const input = {
      shopId: setup.shop.id,
      bookingId: setup.seat.id,
      formVersionId: setup.form.versionId,
      displayedDigest: courseFormDisplayDigest({
        shopId: setup.shop.id,
        bookingId: setup.seat.id,
        formVersionId: displayed.versionId,
        body: displayed.body,
        context: page.enrollment.context,
      }),
      signerName: setup.course.fullName,
      agreed: true,
    };
    expect(await signCourseFormForLink(setup.db, { ...input, token: otherPurpose.token })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await signCourseFormForLink(setup.db, { ...input, token: otherSeat.token })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await signCourseFormForLink(setup.db, { ...input, token: forms.token })).toMatchObject({
      ok: true,
      alreadySigned: false,
    });
    expect(await signCourseFormForLink(setup.db, { ...input, token: ready.token })).toMatchObject({
      ok: true,
      alreadySigned: true,
    });
  });
  it("refuses a student deleted after the page opened, though the link still verifies", async () => {
    const setup = await charterContext(ctx);
    const input = await courseSeatSigning(setup);
    await setup.db
      .update(peopleWithRemoved)
      .set({ deletedAt: setup.now })
      .where(eq(peopleWithRemoved.id, setup.course.personId));
    expect(await verifyCourseFormsLink(setup.db, input.token)).not.toBeNull();
    expect(await signCourseFormForLink(setup.db, input)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(await recordsFor(setup)).toEqual([]);
  });
  it("refuses a form version the shop never wrote, and signs nothing", async () => {
    const setup = await charterContext(ctx);
    const input = await courseSeatSigning(setup);
    expect(
      await signCourseFormForLink(setup.db, { ...input, formVersionId: randomUUID() }),
    ).toEqual({ ok: false, reason: "version_changed" });
    expect(await recordsFor(setup)).toEqual([]);
  });
  it("refuses a digest that is not lower-case hex, even one naming the right words, or that names other words", async () => {
    const setup = await charterContext(ctx);
    const input = await courseSeatSigning(setup);
    for (const displayedDigest of [
      input.displayedDigest.toUpperCase(),
      "",
      "0".repeat(63),
      "0".repeat(64),
    ]) {
      expect(await signCourseFormForLink(setup.db, { ...input, displayedDigest })).toEqual({
        ok: false,
        reason: "version_changed",
      });
    }
    expect(await recordsFor(setup)).toEqual([]);
    expect(await signCourseFormForLink(setup.db, input)).toMatchObject({ ok: true });
  });
});
