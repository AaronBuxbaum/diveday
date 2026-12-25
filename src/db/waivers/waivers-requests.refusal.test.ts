import { and, eq, isNotNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, waiverRecords, waiverTemplates } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertWaiverRecord } from "@/test/rows";
import {
  clearAnswers,
  medicalReferralAnswers,
  now,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { completeWaiver } from "./waivers-completion";
import { recordMedicalEvaluation } from "./waivers-medical";
import { issueWaiverRequest, refusalHoldsSend } from "./waivers-requests";
import { recordWaiverTemplate } from "./waivers-templates";

const fileCtx = fileScopedShopContext();
const waiverContext = waiverContextFor(fileCtx);
const minute = 60_000;
const answeredAt = new Date(now.getTime() + minute);
const later = new Date(now.getTime() + 10 * minute);

async function shopWithStaff() {
  const context = await waiverContext();
  const staff = await listStaff(context.db, context.shop.id);
  const owner = staff.find((row) => row.roles.includes("owner"))?.person;
  const captain = staff.find(
    (row) =>
      row.roles.includes("captain") &&
      !row.roles.includes("owner") &&
      !row.roles.includes("manager"),
  )?.person;
  if (!owner || !captain) throw new Error("demo owner and captain missing");
  return { ...context, owner, captain };
}

type Shop = Awaited<ReturnType<typeof shopWithStaff>>;

/** Another seat of the same diver, a week on, with no release of its own yet. */
async function secondSeat({ db, shop, person }: Shop) {
  const startsAt = new Date(now.getTime() + 7 * 24 * 60 * minute);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "A refused diver's second seat",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * minute),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("trip insert failed");
  const seat = await insertBooking(
    db,
    { shopId: shop.id, tripId: trip.id, personId: person.id },
    { status: "booked" },
  );
  return seat.id;
}

async function otherDiversSeat({ db, shop, person }: Shop) {
  const [seat] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.shopId, shop.id), ne(bookings.personId, person.id)))
    .limit(1);
  if (!seat) throw new Error("no other diver's seat");
  return seat.id;
}

async function physicianSaysNo({ db, shop, booking, person, owner }: Shop) {
  const issued = await issueWaiverRequest(db, {
    shopId: shop.id,
    bookingId: booking.id,
    actorPersonId: owner.id,
    now,
  });
  if (!issued.ok) throw new Error(`release refused: ${issued.reason}`);
  await completeWaiver(db, issued.key, {
    signerName: person.fullName,
    agreed: true,
    medicalAnswers: medicalReferralAnswers,
    now,
  });
  const answered = await recordMedicalEvaluation(db, {
    outcome: "not_cleared",
    shopId: shop.id,
    timeZone: shop.timezone,
    personId: person.id,
    recordedByPersonId: owner.id,
    evaluatedOn: "2026-07-18",
    physicianName: "Dr. Imani Reyes",
    now: answeredAt,
  });
  if (!answered.ok) throw new Error(`refusal not recorded: ${answered.reason}`);
}

describe("refusalHoldsSend", () => {
  it("holds nothing for a diver no physician refused", async () => {
    const ctx = await shopWithStaff();
    const base = { shopId: ctx.shop.id, actorPersonId: null, at: later };
    expect(await refusalHoldsSend(ctx.db, { ...base, personId: ctx.person.id })).toBe(false);
    expect(await refusalHoldsSend(ctx.db, { ...base, bookingIds: [ctx.booking.id] })).toBe(false);
  });

  it("holds a send to the refused diver or their seat for anyone but an owner or manager", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const held = (actorPersonId: string | null, target: object) =>
      refusalHoldsSend(ctx.db, { shopId: ctx.shop.id, actorPersonId, at: later, ...target });
    const person = { personId: ctx.person.id };
    const seat = { bookingIds: [ctx.booking.id] };

    expect({
      diverAlone: await held(null, person),
      seatAlone: await held(null, seat),
      captainToDiver: await held(ctx.captain.id, person),
      captainToSeat: await held(ctx.captain.id, seat),
      ownerToDiver: await held(ctx.owner.id, person),
      ownerToSeat: await held(ctx.owner.id, seat),
      nobodyNamed: await held(null, { bookingIds: [] }),
    }).toEqual({
      diverAlone: true,
      seatAlone: true,
      captainToDiver: true,
      captainToSeat: true,
      ownerToDiver: false,
      ownerToSeat: false,
      nobodyNamed: false,
    });
  });

  it("holds a send to several seats while any one of them has no release opened after the refusal", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const seat = await secondSeat(ctx);
    const clearSeat = await otherDiversSeat(ctx);
    const opened = await issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      actorPersonId: ctx.owner.id,
      now: new Date(answeredAt.getTime() + minute),
    });
    if (!opened.ok) throw new Error(`owner's release refused: ${opened.reason}`);
    const held = (bookingIds: string[], shopId = ctx.shop.id) =>
      refusalHoldsSend(ctx.db, { shopId, actorPersonId: null, at: later, bookingIds });

    expect(await held([clearSeat, seat])).toBe(false);
    expect(await held([clearSeat, seat, ctx.booking.id])).toBe(true);
    expect(await held([ctx.booking.id], "00000000-0000-4000-8000-000000000000")).toBe(false);
  });

  it("lets anyone hand over the release the owner opened after the refusal, and only that one", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const seat = await secondSeat(ctx);
    const opened = await issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      actorPersonId: ctx.owner.id,
      now: new Date(answeredAt.getTime() + minute),
    });
    if (!opened.ok) throw new Error(`owner's release refused: ${opened.reason}`);
    const held = (target: object) =>
      refusalHoldsSend(ctx.db, { shopId: ctx.shop.id, actorPersonId: null, at: later, ...target });

    expect({
      thatSeat: await held({ bookingIds: [seat] }),
      theRefusedSeat: await held({ bookingIds: [ctx.booking.id] }),
      withoutASeat: await held({ personId: ctx.person.id }),
    }).toEqual({ thatSeat: false, theRefusedSeat: true, withoutASeat: true });
  });

  it("lets anyone hand over a seatless release the owner opened after the refusal, and not a seat's", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const opened = await issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      personId: ctx.person.id,
      actorPersonId: ctx.owner.id,
      now: new Date(answeredAt.getTime() + minute),
    });
    if (!opened.ok) throw new Error(`owner's release refused: ${opened.reason}`);
    const held = (target: object) =>
      refusalHoldsSend(ctx.db, { shopId: ctx.shop.id, actorPersonId: null, at: later, ...target });

    expect({
      withoutASeat: await held({ personId: ctx.person.id }),
      thatSeat: await held({ bookingIds: [ctx.booking.id] }),
    }).toEqual({ withoutASeat: false, thatSeat: true });
  });

  it("still holds for a release dated the same instant as the refusal", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const opened = await issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      personId: ctx.person.id,
      actorPersonId: ctx.owner.id,
      now: later,
    });
    if (!opened.ok) throw new Error(`owner's release refused: ${opened.reason}`);
    const heldWhenOpenedAt = async (createdAt: Date) => {
      await ctx.db
        .update(waiverRecords)
        .set({ createdAt })
        .where(eq(waiverRecords.id, opened.recordId));
      return refusalHoldsSend(ctx.db, {
        shopId: ctx.shop.id,
        actorPersonId: null,
        at: later,
        personId: ctx.person.id,
      });
    };
    expect(await heldWhenOpenedAt(answeredAt)).toBe(true);
    expect(await heldWhenOpenedAt(new Date(answeredAt.getTime() + 1))).toBe(false);
  });

  it("holds nothing once the diver signed a clean release on the shop's current terms", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const opened = await issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: await secondSeat(ctx),
      actorPersonId: ctx.owner.id,
      now: new Date(answeredAt.getTime() + minute),
    });
    if (!opened.ok) throw new Error(`owner's release refused: ${opened.reason}`);
    const held = () =>
      refusalHoldsSend(ctx.db, {
        shopId: ctx.shop.id,
        actorPersonId: null,
        at: later,
        personId: ctx.person.id,
      });
    expect(await held()).toBe(true);
    const signed = await completeWaiver(ctx.db, opened.key, {
      signerName: ctx.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
      now: new Date(answeredAt.getTime() + 2 * minute),
    });
    expect(signed).toMatchObject({ ok: true });
    expect(await held()).toBe(false);

    await recordWaiverTemplate(ctx.db, {
      shopId: ctx.shop.id,
      title: ctx.template.title,
      body: "New terms the diver has not signed, long enough to be a release.",
    });
    expect(await held()).toBe(true);
  });
});

describe("opening a release while a physician's no stands", () => {
  it("opens one for an owner and refuses a captain or nobody", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const seat = await secondSeat(ctx);
    const open = (actorPersonId?: string | null) =>
      issueWaiverRequest(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: seat,
        ...(actorPersonId === undefined ? {} : { actorPersonId }),
        now: later,
      });

    expect(await open()).toEqual({ ok: false, reason: "not_authorized" });
    expect(await open(null)).toEqual({ ok: false, reason: "not_authorized" });
    expect(await open(ctx.captain.id)).toEqual({ ok: false, reason: "not_authorized" });
    expect(await open(ctx.owner.id)).toMatchObject({ ok: true });
  });

  const openAs = (ctx: Shop, seat: string, actorPersonId: string | null, at: Date) =>
    issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: seat,
      actorPersonId,
      now: at,
    });

  it("reuses for anyone the release the owner opened after the answer", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const seat = await secondSeat(ctx);
    const after = await openAs(ctx, seat, ctx.owner.id, new Date(answeredAt.getTime() + minute));
    if (!after.ok) throw new Error(`owner's release refused: ${after.reason}`);
    expect(await openAs(ctx, seat, null, later)).toMatchObject({
      ok: true,
      recordId: after.recordId,
    });
  });

  it("does not count a release dated the same instant as the answer as opened after it", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    const seat = await secondSeat(ctx);
    const opened = await openAs(ctx, seat, ctx.owner.id, later);
    if (!opened.ok) throw new Error(`owner's release refused: ${opened.reason}`);
    const [refused] = await ctx.db
      .select({ at: waiverRecords.medicalClearanceDeclinedAt })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.personId, ctx.person.id),
          isNotNull(waiverRecords.medicalClearanceDeclinedAt),
        ),
      );
    if (!refused?.at) throw new Error("refusal missing");
    await ctx.db
      .update(waiverRecords)
      .set({ createdAt: refused.at })
      .where(eq(waiverRecords.id, opened.recordId));
    expect(await openAs(ctx, seat, null, later)).toEqual({ ok: false, reason: "not_authorized" });
  });

  it("treats a clean signature of the refusal's own instant as standing", async () => {
    const ctx = await shopWithStaff();
    const clean = await issueWaiverRequest(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.booking.id,
      now,
    });
    if (!clean.ok) throw new Error(`release refused: ${clean.reason}`);
    await completeWaiver(ctx.db, clean.key, {
      signerName: ctx.person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
      now: answeredAt,
    });
    const refusal = {
      shopId: ctx.shop.id,
      bookingId: null,
      personId: ctx.person.id,
      templateId: ctx.template.id,
      status: "medical_review",
      signatureMethod: "typed_consent",
      consentedAt: answeredAt,
      signedAt: answeredAt,
      completedAt: answeredAt,
      medicalReviewRequired: true,
      medicalClearanceDeclinedAt: answeredAt,
      medicalClearanceDeclinedByPersonId: ctx.owner.id,
      medicalClearanceEvaluatedOn: "2026-07-18",
      medicalClearancePhysicianName: "Dr. Imani Reyes",
    } as const;
    await insertWaiverRecord(ctx.db, refusal);
    const again = () =>
      issueWaiverRequest(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.booking.id,
        actorPersonId: ctx.owner.id,
        now: later,
      });
    expect(await again()).toEqual({ ok: false, reason: "already_completed" });
    await ctx.db
      .update(waiverRecords)
      .set({ medicalClearanceDeclinedAt: new Date(answeredAt.getTime() + 1) })
      .where(eq(waiverRecords.medicalClearanceDeclinedByPersonId, ctx.owner.id));
    expect(await again()).toMatchObject({ ok: true });
  });

  it("still holds a send for a refused diver when the shop has no release on file", async () => {
    const ctx = await shopWithStaff();
    await physicianSaysNo(ctx);
    await ctx.db
      .update(waiverTemplates)
      .set({ deletedAt: now })
      .where(eq(waiverTemplates.shopId, ctx.shop.id));
    expect(
      await refusalHoldsSend(ctx.db, {
        shopId: ctx.shop.id,
        actorPersonId: null,
        at: later,
        personId: ctx.person.id,
      }),
    ).toBe(true);
  });
});
