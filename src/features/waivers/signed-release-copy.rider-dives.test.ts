import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingReadiness } from "@/db/boarding/readiness";
import { bookings, peopleWithRemoved } from "@/db/schema/index";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { messageFor } from "@/lib/messages/notifications/render";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { sendSignedReleaseCopy } from "./signed-release-copy";

const fileCtx = fileScopedShopContext();
const now = new Date("2026-08-01T12:00:00.000Z");
const APP = "https://dive.day";

async function seat(person: Partial<typeof peopleWithRemoved.$inferInsert> = {}) {
  const { db, shop } = fileCtx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = trips.find((row) => row.title === "Two-Tank Reef — Molasses & French");
  if (!trip) throw new Error("demo trip missing");
  const [entry] = await getTripRoster(db, shop.id, trip.id);
  if (!entry) throw new Error("demo booking missing");
  await db
    .update(peopleWithRemoved)
    .set({ dateOfBirth: "1990-05-01", email: "ana@example.com", locale: "en-US", ...person })
    .where(eq(peopleWithRemoved.id, entry.person.id));
  return { db, shop, booking: entry.booking, person: entry.person };
}

type Seat = Awaited<ReturnType<typeof seat>>;

async function sign(ctx: Seat, options: { referred?: boolean; guardian?: boolean } = {}) {
  const issued = await issueWaiverRequest(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: ctx.booking.id,
    now,
  });
  if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
  const clear = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);
  const referral = RSTC_QUESTIONNAIRE.questions.find((question) => question.referral);
  if (!referral) throw new Error("questionnaire has no referral question");
  const outcome = await completeWaiver(ctx.db, issued.key, {
    signerName: ctx.person.fullName,
    agreed: true,
    medicalAnswers: options.referred
      ? { ...clear, responses: { ...clear.responses, [referral.id]: true } }
      : clear,
    ...(options.guardian
      ? {
          guardian: {
            name: "Jordan Fischer",
            relationship: "parent" as const,
            email: "jordan@example.com",
            agreed: true,
          },
        }
      : {}),
    now,
  });
  if (!outcome.ok) throw new Error(`sign failed: ${outcome.reason}`);
  return issued.recordId;
}

async function send(ctx: Seat, recordId: string, shopId = ctx.shop.id) {
  const email = fakeEmail();
  const outcome = await sendSignedReleaseCopy(
    ctx.db,
    { shopId, recordId },
    { provider: email.provider, appOrigin: APP },
  );
  const [sent] = email.sent;
  return { outcome, count: email.sent.length, sent };
}

describe("a rider who also dives with the shop", () => {
  it("is still told a physician must sign off, because the same answers hold their dive", async () => {
    const ctx = await seat();
    await ctx.db
      .update(bookings)
      .set({ participantType: "rider", bookedAs: "rider" })
      .where(eq(bookings.id, ctx.booking.id));
    const trips = await upcomingTripsWithCounts(ctx.db, ctx.shop.id, new Date(0));
    const dive = trips.find((row) => row.id !== ctx.booking.tripId && !row.courseId);
    if (!dive) throw new Error("no second departure");
    const [diving] = await ctx.db
      .insert(bookings)
      .values({
        shopId: ctx.shop.id,
        tripId: dive.id,
        personId: ctx.person.id,
        participantType: "diver",
        bookedAs: "diver",
      })
      .returning();
    if (!diving) throw new Error("no dive seat");

    const recordId = await sign(ctx, { referred: true });
    const held = await getBookingReadiness(ctx.db, ctx.shop.id, diving.id);
    expect(held?.blockers.map((blocker) => blocker.code)).toContain("medical_review");

    const { sent } = await send(ctx, recordId);
    if (sent?.kind !== "signed_release_copy") throw new Error("wrong kind sent");
    expect(messageFor(sent).text).toContain("A physician must sign off");
  });
});
