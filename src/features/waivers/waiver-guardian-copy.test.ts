import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { peopleWithRemoved, waiverRecords } from "@/db/schema/index";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest, recordInPersonWaiver } from "@/db/waivers/waivers";
import { messageFor } from "@/lib/messages/notifications/render";
import { escapeHtml } from "@/lib/platform/html";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { withRacingStatement } from "@/test/racing-statement";
import { insertPerson } from "@/test/rows";
import { sendGuardianReleaseCopy } from "./waiver-guardian-copy";

const fileCtx = fileScopedShopContext();

/** The guardian's copy carries no bearer link to a third party: no `http` anywhere in the rendered bytes. */
const now = new Date("2026-08-01T12:00:00.000Z");
const clearAnswers = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);

async function context() {
  const { db, shop } = fileCtx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const trip = trips.find((row) => row.title === "Two-Tank Reef — Molasses & French");
  if (!trip) throw new Error("demo trip missing");
  const [rosterEntry] = await getTripRoster(db, shop.id, trip.id);
  if (!rosterEntry) throw new Error("demo booking missing");
  // Twelve on the demo shop's calendar day at `now`, which is what turns the
  // co-signature rule on.
  await db
    .update(peopleWithRemoved)
    .set({ dateOfBirth: "2014-05-01" })
    .where(eq(peopleWithRemoved.id, rosterEntry.person.id));
  return { db, shop, booking: rosterEntry.booking, person: rosterEntry.person };
}

/**
 * The rendered bytes less the shop's own logo, the one `http` a branded shop's
 * header carries: one `<img>` on DiveDay's own host, never in the subject or
 * the text part, and never carrying a query or fragment a token could ride.
 * Every other `http` in the message is still refused.
 */
function withoutShopLogo(
  rendered: { subject: string; text: string; html: string },
  sent: { sender?: { logoUrl?: string } },
): string {
  const logo = sent.sender?.logoUrl;
  let html = rendered.html;
  if (logo) {
    expect(logo).not.toMatch(/[?#]/);
    expect(`${rendered.subject}\n${rendered.text}`).not.toContain(logo);
    html = html.replace(`<img src="${escapeHtml(logo)}"`, "<img");
  }
  return `${rendered.subject}\n${rendered.text}\n${html}`;
}

async function signOnline(
  ctx: Awaited<ReturnType<typeof context>>,
  guardianEmail: string,
): Promise<string> {
  const issued = await issueWaiverRequest(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: ctx.booking.id,
    now,
  });
  if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
  const outcome = await completeWaiver(ctx.db, issued.key, {
    signerName: ctx.person.fullName,
    agreed: true,
    medicalAnswers: clearAnswers,
    guardian: {
      name: "Jordan Fischer",
      relationship: "parent",
      email: guardianEmail,
      agreed: true,
    },
    now,
  });
  if (!outcome.ok) throw new Error(`sign failed: ${outcome.reason}`);
  return issued.recordId;
}

/** One health answer that needs a physician parks the record in `medical_review`. */
async function signOnlineNeedingAPhysician(
  ctx: Awaited<ReturnType<typeof context>>,
  guardianEmail: string,
): Promise<string> {
  const issued = await issueWaiverRequest(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: ctx.booking.id,
    now,
  });
  if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
  const referral = RSTC_QUESTIONNAIRE.questions.find((question) => question.referral);
  if (!referral) throw new Error("questionnaire has no referral question");
  const outcome = await completeWaiver(ctx.db, issued.key, {
    signerName: ctx.person.fullName,
    agreed: true,
    medicalAnswers: {
      ...clearAnswers,
      responses: { ...clearAnswers.responses, [referral.id]: true },
    },
    guardian: {
      name: "Jordan Fischer",
      relationship: "parent",
      email: guardianEmail,
      agreed: true,
    },
    now,
  });
  if (!outcome.ok) throw new Error(`sign failed: ${outcome.reason}`);
  return issued.recordId;
}

describe("the guardian's copy of a signed release", () => {
  it("sends one copy carrying the release's facts and no link at all", async () => {
    const ctx = await context();
    const recordId = await signOnline(ctx, "jordan@example.com");
    const email = fakeEmail();

    expect(
      await sendGuardianReleaseCopy(
        ctx.db,
        { shopId: ctx.shop.id, recordId },
        { provider: email.provider },
      ),
    ).toEqual({ sent: true });

    expect(email.sent).toHaveLength(1);
    const [sent] = email.sent;
    if (sent?.kind !== "guardian_release_copy") throw new Error("wrong kind sent");
    expect(sent.to).toBe("jordan@example.com");
    expect(sent.diverName).toBe(ctx.person.fullName);
    expect(sent.shopName).toBe(ctx.shop.name);
    // No address for the minor: the copy is never queued (`notificationIsQueueable`).
    expect(sent).not.toHaveProperty("diverEmail");

    // Rendered, because the promise is about what lands in a parent's inbox.
    const rendered = messageFor(sent);
    const body = withoutShopLogo(rendered, sent);
    expect(body).not.toContain("http");
    expect(body).not.toContain("<a ");
    expect(rendered.text).toContain(ctx.person.fullName);
    // No medical answers: the questionnaire is the minor's own health
    // information and a courtesy copy to a third party is not where it goes.
    for (const question of RSTC_QUESTIONNAIRE.questions) {
      expect(body).not.toContain(question.id);
    }
  });

  /** A `medical_review` hold is the one only the parent can clear: they take the child to the physician. */
  it("tells a parent what is owed when the release needs a physician", async () => {
    const ctx = await context();
    const recordId = await signOnlineNeedingAPhysician(ctx, "jordan@example.com");
    const email = fakeEmail();

    expect(
      await sendGuardianReleaseCopy(
        ctx.db,
        { shopId: ctx.shop.id, recordId },
        { provider: email.provider },
      ),
    ).toEqual({ sent: true });

    const [sent] = email.sent;
    if (sent?.kind !== "guardian_release_copy") throw new Error("wrong kind sent");
    expect(sent.medicalReviewPending).toBe(true);

    const rendered = messageFor(sent);
    const body = withoutShopLogo(rendered, sent);
    expect(rendered.text).toContain("physician");
    expect(body).not.toContain("nothing to do");
    // Still a courtesy copy: no link, no token, and no medical answer naming
    // which question was ticked.
    expect(body).not.toContain("http");
    for (const question of RSTC_QUESTIONNAIRE.questions) {
      expect(body).not.toContain(question.id);
    }
  });

  it("says nothing is owed when no physician is", async () => {
    const ctx = await context();
    const recordId = await signOnline(ctx, "jordan@example.com");
    const email = fakeEmail();
    await sendGuardianReleaseCopy(
      ctx.db,
      { shopId: ctx.shop.id, recordId },
      { provider: email.provider },
    );
    const [sent] = email.sent;
    if (sent?.kind !== "guardian_release_copy") throw new Error("wrong kind sent");
    expect(sent.medicalReviewPending).toBe(false);
    expect(messageFor(sent).text).not.toContain("physician");
  });

  it("sends nothing when the family gave no address", async () => {
    const ctx = await context();
    const recordId = await signOnline(ctx, "");
    const email = fakeEmail();

    expect(
      await sendGuardianReleaseCopy(
        ctx.db,
        { shopId: ctx.shop.id, recordId },
        { provider: email.provider },
      ),
    ).toEqual({ sent: false, reason: "no_guardian_email" });
    expect(email.sent).toEqual([]);

    // ...and the release itself is recorded, co-signed, with a null address.
    const [record] = await ctx.db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.id, recordId));
    expect(record).toMatchObject({ guardianName: "Jordan Fischer", guardianEmail: null });
    expect(record?.guardianSignedAt).not.toBeNull();
  });

  it("sends nothing for a paper record, which never collects an address", async () => {
    const ctx = await context();
    const [staff] = await listStaff(ctx.db, ctx.shop.id);
    if (!staff) throw new Error("demo staff missing");
    const recorded = await recordInPersonWaiver(ctx.db, {
      shopId: ctx.shop.id,
      subject: { bookingId: ctx.booking.id },
      recordedByPersonId: staff.person.id,
      medicalAttested: true,
      guardian: { name: "Jordan Fischer", relationship: "parent" },
      now,
    });
    if (!recorded.ok) throw new Error(`expected a record: ${recorded.reason}`);
    const email = fakeEmail();

    expect(
      await sendGuardianReleaseCopy(
        ctx.db,
        { shopId: ctx.shop.id, recordId: recorded.recordId },
        { provider: email.provider },
      ),
    ).toEqual({ sent: false, reason: "no_guardian_email" });
    expect(email.sent).toEqual([]);
  });

  it("refuses to read a record belonging to another shop", async () => {
    const ctx = await context();
    const recordId = await signOnline(ctx, "jordan@example.com");
    const email = fakeEmail();

    expect(
      await sendGuardianReleaseCopy(
        ctx.db,
        { shopId: "00000000-0000-4000-8000-00000000dead", recordId },
        { provider: email.provider },
      ),
    ).toEqual({ sent: false, reason: "not_found" });
    expect(email.sent).toEqual([]);
  });

  it("sends nothing about a release that left the diver, or a diver removed, before the send", async () => {
    const ctx = await context();
    const recordId = await signOnline(ctx, "jordan@example.com");
    const email = fakeEmail();
    const send = (db: AppDb) =>
      sendGuardianReleaseCopy(db, { shopId: ctx.shop.id, recordId }, { provider: email.provider });
    const survivor = await insertPerson(ctx.db, ctx.shop.id, { fullName: "Merge Survivor" });
    const moved = withRacingStatement(ctx.db, /from "people"/, (executor) =>
      executor
        .update(waiverRecords)
        .set({ personId: survivor.id })
        .where(eq(waiverRecords.id, recordId)),
    );
    expect(await send(moved)).toEqual({ sent: false, reason: "not_found" });

    await ctx.db
      .update(peopleWithRemoved)
      .set({ deletedAt: now })
      .where(eq(peopleWithRemoved.id, survivor.id));
    expect(await send(ctx.db)).toEqual({ sent: false, reason: "not_found" });
    expect(email.sent).toEqual([]);
  });
});
