import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { verifyBookingCapability } from "@/db/bookings/booking-capabilities";
import { bookingCapabilities, bookings, peopleWithRemoved } from "@/db/schema/index";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { messageFor } from "@/lib/messages/notifications/render";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { sendSignedReleaseCopy } from "./signed-release-copy";
import { sendGuardianReleaseCopy } from "./waiver-guardian-copy";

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

describe("an adult's copy of the release they signed", () => {
  it("carries the release's own words and says nothing about a doctor when none is owed", async () => {
    const ctx = await seat();
    const { outcome, sent } = await send(ctx, await sign(ctx));

    expect(outcome).toEqual({ sent: true });
    if (sent?.kind !== "signed_release_copy") throw new Error("wrong kind sent");
    expect(sent.to).toBe("ana@example.com");
    expect(sent.medicalReviewPending).toBe(false);
    expect(sent.doctorFormUrl).toBeUndefined();
    const { text } = messageFor(sent);
    expect(text).toContain(sent.releaseBody.trim());
    expect(text).not.toContain("physician must");
  });

  it("says a physician must sign off, and links the doctor's form on the diver's own link", async () => {
    const ctx = await seat();
    const { sent } = await send(ctx, await sign(ctx, { referred: true }));

    if (sent?.kind !== "signed_release_copy") throw new Error("wrong kind sent");
    expect(sent.medicalReviewPending).toBe(true);
    const url = new URL(sent.doctorFormUrl ?? "");
    const token = url.pathname.match(/^\/ready\/([^/]+)\/waiver\/doctor$/)?.[1];
    expect(token).toBeTruthy();
    expect(
      await verifyBookingCapability(ctx.db, { token: token ?? "", purpose: "readiness", now }),
    ).toMatchObject({ bookingId: ctx.booking.id });
    const { text } = messageFor(sent);
    expect(text).toContain("A physician must sign off your medical answers before you dive.");
    expect(text).toContain(url.toString());
    const words = text.replace(/https?:\/\/\S+/g, "");
    for (const question of RSTC_QUESTIONNAIRE.questions) {
      expect(words).not.toContain(question.id);
      expect(text).not.toContain(question.prompt);
    }
  });

  it("never tells a rider that a physician must sign off", async () => {
    const ctx = await seat();
    await ctx.db
      .update(bookings)
      .set({ participantType: "rider", bookedAs: "rider" })
      .where(eq(bookings.id, ctx.booking.id));
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(and(eq(bookings.personId, ctx.person.id), ne(bookings.id, ctx.booking.id)));
    const { sent } = await send(ctx, await sign(ctx, { referred: true }));
    if (sent?.kind !== "signed_release_copy") throw new Error("wrong kind sent");
    expect(messageFor(sent).text).not.toContain("A physician must sign off");
  });

  it("reads in the diver's language around the English release", async () => {
    const ctx = await seat({ locale: "es-ES" });
    const { sent } = await send(ctx, await sign(ctx, { referred: true }));
    if (sent?.kind !== "signed_release_copy") throw new Error("wrong kind sent");
    const { text } = messageFor(sent);
    expect(text).toContain("Un médico debe aprobar tus respuestas médicas antes de que bucees.");
    for (const paragraph of sent.releaseBody.trim().split("\n\n")) {
      expect(text).toContain(paragraph);
    }
    expect(text).toContain("Traducción de cortesía; firmas el texto en inglés.");
    expect(text).toContain(
      "> He leído esta exención completa, la entiendo y la acepto libremente.",
    );
  });

  it("leaves a co-signed release to the guardian's own copy", async () => {
    const ctx = await seat({ dateOfBirth: "2014-05-01" });
    const recordId = await sign(ctx, { guardian: true });
    expect(await send(ctx, recordId)).toMatchObject({
      outcome: { sent: false, reason: "co_signed" },
      count: 0,
    });
  });

  it("leaves an adult's release out of the guardian's copy", async () => {
    const ctx = await seat();
    const email = fakeEmail();
    expect(
      await sendGuardianReleaseCopy(
        ctx.db,
        { shopId: ctx.shop.id, recordId: await sign(ctx) },
        { provider: email.provider },
      ),
    ).toEqual({ sent: false, reason: "not_co_signed" });
  });

  it("never uses a seat's shared inbox for a signer with no address of their own", async () => {
    const ctx = await seat({ email: null });
    await ctx.db
      .update(bookings)
      .set({ deliveryEmail: "lead@example.com" })
      .where(eq(bookings.id, ctx.booking.id));
    const recordId = await sign(ctx, { referred: true });
    expect(await send(ctx, recordId)).toMatchObject({
      outcome: { sent: false, reason: "no_email" },
      count: 0,
    });
  });

  it.each([
    ["a seat not matched to its diver", { identityUnconfirmedAt: now }],
    ["an unclaimed seat whose address the lead typed", { contactTypedByLeadAt: now }],
  ])("sends nothing, and mints no link, for %s", async (_, change) => {
    const ctx = await seat();
    const recordId = await sign(ctx, { referred: true });
    await ctx.db.update(bookings).set(change).where(eq(bookings.id, ctx.booking.id));
    const links = () =>
      ctx.db
        .select({ id: bookingCapabilities.id })
        .from(bookingCapabilities)
        .where(eq(bookingCapabilities.bookingId, ctx.booking.id));
    const before = await links();
    expect(await send(ctx, recordId)).toMatchObject({
      outcome: { sent: false, reason: "address_unproven" },
      count: 0,
    });
    expect(await links()).toHaveLength(before.length);
  });

  it("sends nothing before the release is signed", async () => {
    const ctx = await seat();
    const issued = await issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.booking.id,
      now,
    });
    if (!issued.ok) throw new Error("issue failed");
    expect((await send(ctx, issued.recordId)).outcome).toEqual({
      sent: false,
      reason: "not_signed",
    });
  });

  it("does not read another shop's release", async () => {
    const ctx = await seat();
    const recordId = await sign(ctx);
    expect(await send(ctx, recordId, "00000000-0000-4000-8000-00000000dead")).toMatchObject({
      outcome: { sent: false, reason: "not_found" },
      count: 0,
    });
  });
});
