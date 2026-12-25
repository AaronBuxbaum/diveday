import { and, eq, gt, isNotNull, ne } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bookingCapabilities, bookings, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";
import { createCourseForm } from "@/db/training/course-forms";
import { setCourseFormRequirements } from "@/db/training/course-forms-requirements";
import { listStaff } from "@/db/trips/trips";
import type { CourtesyProviders } from "@/lib/messages/notifications/courtesy";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { openDoor } from "@/test/fakes";
import { withRacingStatement } from "@/test/racing-statement";
import { deliverWaiverBatch, issueAndDeliverWaiver } from "./waiver-issue";
import { completeWaiver, issueWaiverRequest } from "./waivers";

const ctx = fileScopedShopContext({ realShop: true });

afterEach(() => vi.unstubAllEnvs());

/** A course seat whose release is signed and whose course form is owed. */
async function signedCourseSeat() {
  const { db, shop } = ctx;
  const [seat] = await db
    .select({
      bookingId: bookings.id,
      personId: bookings.personId,
      tripId: tripsWithDeleted.id,
      courseId: tripsWithDeleted.courseId,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shop.id),
        isNotNull(tripsWithDeleted.courseId),
        ne(bookings.status, "cancelled"),
        ne(tripsWithDeleted.status, "cancelled"),
        gt(tripsWithDeleted.startsAt, nowDate()),
      ),
    )
    .limit(1);
  if (!seat?.courseId) throw new Error("demo course seat missing");
  await db
    .update(peopleWithRemoved)
    .set({ fullName: "Nora Quinn", email: "delivered@dive.day", dateOfBirth: "1990-04-02" })
    .where(eq(peopleWithRemoved.id, seat.personId));
  await db
    .update(bookings)
    .set({ identityUnconfirmedAt: null })
    .where(eq(bookings.id, seat.bookingId));
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("demo staff missing");
  const form = await createCourseForm(db, {
    shopId: shop.id,
    title: "Course release",
    body: "I will follow the instructor's plan for every in-water session of this course.",
    actorPersonId: staff.person.id,
  });
  await setCourseFormRequirements(db, {
    mayNarrow: true,
    shopId: shop.id,
    courseId: seat.courseId,
    formIds: [form.id],
  });
  const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: seat.bookingId });
  if (issued.ok) {
    const completed = await completeWaiver(db, issued.key, {
      signerName: "Nora Quinn",
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    expect(completed).toMatchObject({ ok: true });
  }
  return { db, shop, bookingId: seat.bookingId, personId: seat.personId, tripId: seat.tripId };
}

async function formsLinks(bookingId: string) {
  return ctx.db
    .select({ id: bookingCapabilities.id })
    .from(bookingCapabilities)
    .where(
      and(
        eq(bookingCapabilities.bookingId, bookingId),
        eq(bookingCapabilities.purpose, "course_forms"),
      ),
    );
}

describe("the course-forms link and a lead-typed minor's address (issue #4033)", () => {
  it("sends no forms link to an address the party's lead typed", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.test");
    const { db, shop, bookingId } = await signedCourseSeat();
    await db
      .update(bookings)
      .set({ contactTypedByLeadAt: nowDate(), claimedAt: null })
      .where(eq(bookings.id, bookingId));

    const result = await issueAndDeliverWaiver(db, shop.id, bookingId, { channel: "email" });

    expect(result).toMatchObject({ ok: true, delivery: "guardian_needed", token: null });
    expect(await formsLinks(bookingId)).toEqual([]);
  });

  it("still hands the desk a copied forms link", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.test");
    const { db, shop, bookingId } = await signedCourseSeat();
    await db
      .update(bookings)
      .set({ contactTypedByLeadAt: nowDate(), claimedAt: null })
      .where(eq(bookings.id, bookingId));

    const result = await issueAndDeliverWaiver(db, shop.id, bookingId, { channel: "link" });

    expect(result).toMatchObject({ ok: true, delivery: "link_only" });
    expect(await formsLinks(bookingId)).toHaveLength(1);
  });

  const failing: CourtesyProviders = {
    whatsapp: null,
    sms: openDoor({ send: async () => ({ status: "failed", errorCode: "provider_error" }) }),
  };

  it.each([
    ["no number on file", null, failing, "no_phone"],
    ["a text the carrier refused", "+13055550177", failing, "failed"],
    ["no sender set up", "+13055550177", undefined, "unconfigured"],
  ] as const)(
    "names why a forms text did not go: %s",
    async (_why, phone, textProviders, delivery) => {
      vi.stubEnv("APP_HOST", "https://diveday.test");
      const { db, shop, bookingId, personId } = await signedCourseSeat();
      await db.update(peopleWithRemoved).set({ phone }).where(eq(peopleWithRemoved.id, personId));
      expect(
        await issueAndDeliverWaiver(db, shop.id, bookingId, { channel: "sms", textProviders }),
      ).toMatchObject({ ok: true, delivery, path: expect.stringContaining("/") });
    },
  );

  it("hands over the forms path when there is no address to mail or no app origin", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.test");
    const { db, shop, bookingId, personId } = await signedCourseSeat();
    await db
      .update(peopleWithRemoved)
      .set({ email: null })
      .where(eq(peopleWithRemoved.id, personId));
    const batch = await deliverWaiverBatch(db, shop.id, {
      bookingIds: [bookingId],
      channel: "email",
      actorPersonId: null,
    });
    expect(batch.links).toEqual([
      expect.objectContaining({ reason: "no_email", path: expect.stringContaining("/") }),
    ]);
    vi.stubEnv("APP_HOST", "");
    expect(await issueAndDeliverWaiver(db, shop.id, bookingId)).toMatchObject({
      ok: true,
      delivery: "no_app_origin",
    });
  });

  it("sends no forms on a rehearsal, only the link for the desk", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.test");
    const { db, shop, bookingId, tripId } = await signedCourseSeat();
    await db
      .update(tripsWithDeleted)
      .set({ isRehearsal: true, isPrivate: true })
      .where(eq(tripsWithDeleted.id, tripId));
    expect(await issueAndDeliverWaiver(db, shop.id, bookingId, { channel: "email" })).toMatchObject(
      { ok: true, delivery: "link_only" },
    );
  });

  it("falls back to the signed release when the seat is given up before the link is made", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.test");
    const { db, shop, bookingId } = await signedCourseSeat();
    const racing = withRacingStatement(
      db,
      /"ends_at".*"contact_typed_by_lead_at".* from "bookings".*for /,
      (executor) =>
        executor.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId)),
    );
    expect(await issueAndDeliverWaiver(racing, shop.id, bookingId)).toMatchObject({
      ok: false,
      reason: "already_completed",
    });
    expect(await formsLinks(bookingId)).toEqual([]);
  });
});
