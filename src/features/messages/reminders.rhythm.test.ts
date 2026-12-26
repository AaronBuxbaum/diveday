import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createCard, deleteCard, getBookingReadiness, reviewCard } from "@/db/boarding/readiness";
import { createBookingParty } from "@/db/bookings/bookings";
import {
  bookings,
  courses,
  notificationDeliveries,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { recordCourseMaterialsDone } from "@/features/training/course-materials";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { sendDueReminders } from "./reminders";
import { emailsFor, PHONE } from "./reminders.test-support";

async function reminderContext(source: Awaited<ReturnType<typeof seededShopContext>> = ctx) {
  const { db, shop } = source;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const party = await createBookingParty(db, [
    {
      actor: "staff",
      shopId: shop.id,
      tripId: reef.id,
      fullName: "Pat Party",
      email: "reminders-pat@example.com",
    },
  ]);
  if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
  const bookingId = party.bookings[0].bookingId;
  const [person] = await db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.email, "reminders-pat@example.com"));
  const inWeekBucket = new Date(reef.startsAt.getTime() - 100 * 60 * 60 * 1000);
  return { db, shop, reef, bookingId, personId: person.id, inWeekBucket };
}

function rowsFor(db: Awaited<ReturnType<typeof reminderContext>>["db"], bookingId: string) {
  return db
    .select()
    .from(notificationDeliveries)
    .where(eq(notificationDeliveries.bookingId, bookingId));
}

const ctx = fileScopedShopContext({ realShop: true });

/** A suppression regresses as silence, so the first case proves an un-ready diver is still reminded. */
describe("sendDueReminders and the reminder rhythm", () => {
  /** Everything the seeded reef trip gates on, cleared for this one diver. */
  async function makeReady(ctx: Awaited<ReturnType<typeof reminderContext>>) {
    const { db, shop, bookingId, personId } = ctx;
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId });
    if (!issued.ok) throw new Error(`waiver issue failed: ${issued.reason}`);
    const signed = await completeWaiver(db, issued.key, {
      signerName: "Pat Party",
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    if (!signed.ok) throw new Error(`waiver signing failed: ${signed.reason}`);

    const card = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId,
      agency: "padi",
      level: "open_water",
      identifier: "PADI-OW-RHYTHM-1",
    });
    if (!card) throw new Error("certification not created");
    await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
    });

    // Proven ready, so a seed that grows a gate fails here rather than making the cases tautologies.
    const readiness = await getBookingReadiness(db, shop.id, bookingId);
    expect(readiness).toEqual({ status: "ready", blockers: [] });
    return card;
  }

  const pass = (
    db: Awaited<ReturnType<typeof reminderContext>>["db"],
    now: Date,
    email = fakeEmail(),
  ) =>
    sendDueReminders(db, {
      now,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      whatsAppProviders: new Map(),
    });

  it("still sends the 7-day email when the diver has a waiver and a card outstanding", async () => {
    const { db, shop, bookingId, inWeekBucket } = await reminderContext();
    // The state this whole feature must never suppress.
    expect((await getBookingReadiness(db, shop.id, bookingId))?.status).not.toBe("ready");
    const email = fakeEmail();

    await pass(db, inWeekBucket, email);

    expect(emailsFor(email, bookingId)).toHaveLength(1);
    expect(await rowsFor(db, bookingId)).toHaveLength(1);
  });

  it("holds the 7-day nudge for a diver with nothing left to do, and records nothing", async () => {
    // Compared with a control run: the seeded shop has other bookings on the same board.
    const control = await reminderContext(await seededShopContext());
    const controlSummary = await pass(control.db, control.inWeekBucket);

    const ctx = await reminderContext();
    await makeReady(ctx);
    const email = fakeEmail();
    const summary = await pass(ctx.db, ctx.inWeekBucket, email);

    expect(emailsFor(email, ctx.bookingId)).toHaveLength(0);
    // No delivery row at all: a falsified one would stop the nudge re-arming.
    expect(await rowsFor(ctx.db, ctx.bookingId)).toHaveLength(0);
    expect(summary.settled).toBe(controlSummary.settled + 1);
    expect(summary.sent).toBe(controlSummary.sent - 1);
    expect(summary.failed).toBe(controlSummary.failed);
  });

  it("re-arms inside the same week when the diver stops being ready", async () => {
    const ctx = await reminderContext();
    const card = await makeReady(ctx);
    const email = fakeEmail();

    await pass(ctx.db, ctx.inWeekBucket, email);
    expect(emailsFor(email, ctx.bookingId)).toHaveLength(0);

    // The card comes off the record an hour later, inside the week-wide bucket. The
    // suppressed pass wrote nothing, so the cadence is un-sent and the next pass sends it.
    const off = { shopId: ctx.shop.id, certificationId: card.id, deletedByPersonId: card.personId };
    await deleteCard(ctx.db, { ...off, kind: "level" });
    await pass(ctx.db, new Date(ctx.inWeekBucket.getTime() + 60 * 60 * 1000), email);

    expect(emailsFor(email, ctx.bookingId)).toHaveLength(1);
    expect(await rowsFor(ctx.db, ctx.bookingId)).toHaveLength(1);
  });

  it("sends the 24-hour reminder to a fully ready diver anyway", async () => {
    // Its utility is the dock call and the conditions, not the to-do list.
    const ctx = await reminderContext();
    await makeReady(ctx);
    const email = fakeEmail();
    const dockDay = new Date(ctx.reef.startsAt.getTime() - 6 * 60 * 60 * 1000);

    await pass(ctx.db, dockDay, email);

    expect(emailsFor(email, ctx.bookingId)).toHaveLength(1);
    const [reminder] = emailsFor(email, ctx.bookingId);
    expect(reminder).toMatchObject({
      kind: "trip_reminder_24h",
      outstanding: [],
      diverName: expect.any(String),
      meetingPoint: { label: expect.any(String) },
    });
  });

  it("names each thing left in the 24-hour email, and the crew's conditions", async () => {
    const ctx = await reminderContext();
    await ctx.db
      .update(tripsWithDeleted)
      .set({ conditionsSummary: "Calm all day" })
      .where(eq(tripsWithDeleted.id, ctx.reef.id));
    const email = fakeEmail();

    await pass(ctx.db, new Date(ctx.reef.startsAt.getTime() - 6 * 60 * 60 * 1000), email);

    const [reminder] = emailsFor(email, ctx.bookingId);
    if (reminder?.kind !== "trip_reminder_24h") throw new Error("no night-before reminder");
    expect(reminder.outstanding).toContain("certification_missing");
    expect(reminder.forecast).toMatch(/^Calm all day\./);
  });

  it("counts a settled diver with no reachable channel as settled, never as failed", async () => {
    // The suppression runs before the no-email-no-phone branch.
    const control = await reminderContext(await seededShopContext());
    const controlSummary = await pass(control.db, control.inWeekBucket);

    const ctx = await reminderContext();
    await makeReady(ctx);
    await ctx.db
      .update(peopleWithRemoved)
      .set({ email: null, phone: null })
      .where(eq(peopleWithRemoved.id, ctx.personId));

    const summary = await pass(ctx.db, ctx.inWeekBucket);

    expect(await rowsFor(ctx.db, ctx.bookingId)).toHaveLength(0);
    expect(summary.settled).toBe(controlSummary.settled + 1);
    expect(summary.failed).toBe(controlSummary.failed);
  });

  describe("course learning materials (ADR 20261008-course-learning-materials)", () => {
    async function asCourseSession(ctx: Awaited<ReturnType<typeof reminderContext>>) {
      const [course] = await ctx.db
        .update(courses)
        .set({
          learningMaterials: [{ name: "Open Water eLearning", url: "https://www.padi.com/" }],
        })
        .where(and(eq(courses.shopId, ctx.shop.id), eq(courses.title, "Open Water Diver")))
        .returning({ id: courses.id });
      if (!course) throw new Error("the seeded shop has no Open Water course");
      await ctx.db
        .update(tripsWithDeleted)
        .set({ courseId: course.id })
        .where(eq(tripsWithDeleted.id, ctx.reef.id));
    }

    it("still nudges a ready student whose materials are not done, and lists them", async () => {
      const ctx = await reminderContext();
      await asCourseSession(ctx);
      await makeReady(ctx);
      const email = fakeEmail();

      await pass(ctx.db, ctx.inWeekBucket, email);

      const [sent] = emailsFor(email, ctx.bookingId);
      expect(sent?.kind).toBe("trip_reminder_7d");
      // The materials are the thread's to list; the email counts them as the
      // one thing left, so the sentence says so.
      expect(sent && "open" in sent ? sent.open : null).toBe(1);
      expect(sent && "learningMaterials" in sent).toBe(false);
    });

    it("stops nudging once a staffer ticks the materials done", async () => {
      const ctx = await reminderContext();
      await asCourseSession(ctx);
      await makeReady(ctx);
      const [staff] = await listStaff(ctx.db, ctx.shop.id);
      if (!staff) throw new Error("the seeded shop has no staff");
      const ticked = await recordCourseMaterialsDone(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.bookingId,
        staffPersonId: staff.person.id,
        done: true,
      });
      expect(ticked).toEqual({ ok: true });
      const email = fakeEmail();

      await pass(ctx.db, ctx.inWeekBucket, email);

      expect(emailsFor(email, ctx.bookingId)).toHaveLength(0);
    });

    it("tells the email it is a course session, so the sentence says it starts", async () => {
      const ctx = await reminderContext();
      await asCourseSession(ctx);
      const email = fakeEmail();

      await pass(ctx.db, ctx.inWeekBucket, email);

      const [sent] = emailsFor(email, ctx.bookingId);
      expect(sent && "courseSession" in sent ? sent.courseSession : null).toBe(true);
    });

    it("texts a phone-only student the materials in their own clause, with the first link, on a seat that gets no trip-prep link", async () => {
      const ctx = await reminderContext();
      await asCourseSession(ctx);
      await ctx.db
        .update(peopleWithRemoved)
        .set({ email: null, phone: PHONE })
        .where(eq(peopleWithRemoved.id, ctx.personId));
      await ctx.db
        .update(bookings)
        .set({ contactTypedByLeadAt: ctx.inWeekBucket, claimedAt: null })
        .where(eq(bookings.id, ctx.bookingId));
      const sms = fakeSms();

      await sendDueReminders(ctx.db, {
        now: ctx.inWeekBucket,
        emailProvider: fakeEmail().provider,
        smsProvider: sms.provider,
      });

      const [text] = sms.sent.filter((m) => m.to === PHONE);
      expect(text?.body).toContain(
        "Before your first day: Open Water eLearning (https://www.padi.com/).",
      );
      const todo = text?.body.split("Still to sort before you board:")[1] ?? "";
      expect(todo.split("Before your first day:")[0]).not.toContain("Open Water eLearning");
      expect(text?.body).not.toContain("/ready/");
      // A course starts; it does not sail, and names no dock.
      expect(text?.body).not.toContain("dock");
    });
  });
});
