// @vitest-environment node
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { courses, peopleWithRemoved, tripsWithDeleted as tripRows } from "@/db/schema/index";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { nextCourseAfter, tellCourseCertified } from "./course-certified";

/**
 * **Becoming certified is told to the student**:
 * one message by the diver's usual channel, with the shop's next course on
 * from the new level, and nothing for a diver the shop cannot reach.
 */
const ctx = fileScopedShopContext({ realShop: true });

async function courseSeat() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const session = trips.find((trip) => trip.title.startsWith("Advanced Open Water Diver"));
  if (!session) throw new Error("the seeded shop is missing a course session");
  const [student] = await getTripRoster(db, shop.id, session.id);
  if (!student) throw new Error("the seeded course session has an empty roster");
  return { db, shop, tripId: session.id, personId: student.person.id };
}

const input = (seat: Awaited<ReturnType<typeof courseSeat>>) => ({
  shopId: seat.shop.id,
  personId: seat.personId,
  tripId: seat.tripId,
  certificationId: randomUUID(),
  level: "advanced_open_water" as const,
  recordedAt: new Date("2026-10-25T15:00:00Z"),
});

describe("tellCourseCertified", () => {
  it("emails the student their level, with the next course on from it", async () => {
    const seat = await courseSeat();
    const { db, shop } = seat;
    await db
      .update(peopleWithRemoved)
      .set({ email: "student@example.com" })
      .where(eq(peopleWithRemoved.id, seat.personId));
    const email = fakeEmail();
    expect(
      await tellCourseCertified(db, input(seat), {
        emailProvider: email.provider,
        appOrigin: "https://diveday.test",
      }),
    ).toBe("sent");
    expect(email.sent).toHaveLength(1);
    const [sent] = email.sent;
    expect(sent).toMatchObject({
      kind: "course_certified",
      to: "student@example.com",
      level: "advanced_open_water",
    });
    if (sent?.kind !== "course_certified") throw new Error("wrong kind");
    // The course's agency travels with it, so the message can say who issues
    // the card.
    expect(sent.agency).toBeTruthy();
    // And its title: the card is the course the shop ran, not DiveDay's rung.
    const [issuing] = await db
      .select({ title: courses.title, agency: courses.agency })
      .from(courses)
      .innerJoin(tripRows, eq(tripRows.courseId, courses.id))
      .where(eq(tripRows.id, seat.tripId));
    expect(sent.courseTitle).toBe(issuing?.title);
    expect(sent.junior).toBeUndefined();
    const next = await nextCourseAfter(db, shop.id, "advanced_open_water", issuing?.agency ?? null);
    if (next) {
      expect(sent.nextCourse?.url).toBe(`https://diveday.test/s/${shop.slug}/courses/${next.slug}`);
    } else {
      expect(sent.nextCourse).toBeUndefined();
    }
  });

  it("names no next course when the shop teaches nothing past the new level", async () => {
    const seat = await courseSeat();
    await seat.db
      .update(peopleWithRemoved)
      .set({ email: "student@example.com" })
      .where(eq(peopleWithRemoved.id, seat.personId));
    await seat.db
      .update(courses)
      .set({ minimumCertificationLevel: null })
      .where(eq(courses.shopId, seat.shop.id));
    const email = fakeEmail();
    expect(await tellCourseCertified(seat.db, input(seat), { emailProvider: email.provider })).toBe(
      "sent",
    );
    const [sent] = email.sent;
    if (sent?.kind !== "course_certified") throw new Error("wrong kind");
    expect(sent.nextCourse).toBeUndefined();
  });

  it("tells a diver under 15 on the recorded date that the card is Junior", async () => {
    const seat = await courseSeat();
    await seat.db
      .update(peopleWithRemoved)
      .set({ email: "junior@example.com", dateOfBirth: "2012-06-01" })
      .where(eq(peopleWithRemoved.id, seat.personId));
    const email = fakeEmail();
    await tellCourseCertified(seat.db, input(seat), { emailProvider: email.provider });
    const [sent] = email.sent;
    if (sent?.kind !== "course_certified") throw new Error("wrong kind");
    expect(sent.junior).toBe(true);
  });

  it("texts a student with a phone and no email", async () => {
    const seat = await courseSeat();
    await seat.db
      .update(peopleWithRemoved)
      .set({ email: null, phone: "+13055550142" })
      .where(eq(peopleWithRemoved.id, seat.personId));
    const sms = fakeSms();
    expect(
      await tellCourseCertified(seat.db, input(seat), {
        smsProvider: sms.provider,
        whatsAppProviders: new Map(),
      }),
    ).toBe("sent");
    expect(sms.sent).toHaveLength(1);
    expect(sms.sent[0]?.body).toContain(seat.shop.name);
  });

  it("sends nothing to a student the shop cannot reach", async () => {
    const seat = await courseSeat();
    await seat.db
      .update(peopleWithRemoved)
      .set({ email: null, phone: null })
      .where(eq(peopleWithRemoved.id, seat.personId));
    const email = fakeEmail();
    expect(await tellCourseCertified(seat.db, input(seat), { emailProvider: email.provider })).toBe(
      "no_contact",
    );
    expect(email.sent).toHaveLength(0);
  });

  it("says a text or an email that did not go out was not sent", async () => {
    const seat = await courseSeat();
    const setContact = (contact: { email: string | null; phone: string | null }) =>
      seat.db.update(peopleWithRemoved).set(contact).where(eq(peopleWithRemoved.id, seat.personId));
    await setContact({ email: "bounced@example.com", phone: null });
    const refused = async () => ({ status: "failed" as const, error: "refused" });
    expect(
      await tellCourseCertified(seat.db, input(seat), { emailProvider: { send: refused } }),
    ).toBe("not_sent");
    await setContact({ email: null, phone: "+13055550142" });
    expect(
      await tellCourseCertified(seat.db, input(seat), {
        smsProvider: { send: refused },
        whatsAppProviders: new Map(),
      }),
    ).toBe("not_sent");
  });

  it("names no course or agency on a departure that is not a course", async () => {
    const seat = await courseSeat();
    await seat.db
      .update(peopleWithRemoved)
      .set({ email: "student@example.com", dateOfBirth: null })
      .where(eq(peopleWithRemoved.id, seat.personId));
    await seat.db.update(tripRows).set({ courseId: null }).where(eq(tripRows.id, seat.tripId));
    const email = fakeEmail();
    expect(
      await tellCourseCertified(seat.db, input(seat), {
        emailProvider: email.provider,
      }),
    ).toBe("sent");
    const [sent] = email.sent;
    if (sent?.kind !== "course_certified") throw new Error("wrong kind");
    expect(sent.courseTitle).toBeUndefined();
    expect(sent.agency).toBeUndefined();
    expect(sent.junior).toBeUndefined();
  });

  it("never reaches another shop's departure", async () => {
    const seat = await courseSeat();
    const email = fakeEmail();
    expect(
      await tellCourseCertified(
        seat.db,
        { ...input(seat), shopId: randomUUID() },
        { emailProvider: email.provider },
      ),
    ).toBe("skipped");
    expect(email.sent).toHaveLength(0);
  });
});
