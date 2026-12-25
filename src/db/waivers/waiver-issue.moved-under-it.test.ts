import { and, eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import {
  activityEvents,
  bookingCapabilities,
  bookings,
  capabilities,
  peopleWithRemoved,
  waiverDeliveries,
} from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type { NotificationProvider } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import { insertBooking, insertPerson } from "@/test/rows";
import { shopStaffer } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { emailFreshWaiverLink, issueAndDeliverWaiver } from "./waiver-issue";
import {
  confirmClaimedSeat,
  openJoinSignStep,
  resendConfirmationWithWaiver,
  sendReleasesOnceIdentityKnown,
  settleJoinWaiverDelivery,
} from "./waiver-join-send";
import { issueAndDeliverPersonWaiver } from "./waiver-person-send";
import { completeWaiver, issueWaiverRequest } from "./waivers";

const ctx = fileScopedShopContext({ realShop: true });

afterEach(() => vi.unstubAllEnvs());

function mail() {
  const kinds: string[] = [];
  const provider: NotificationProvider = {
    async send(notification) {
      kinds.push(notification.kind);
      return { status: "sent", providerMessageId: `mail-${kinds.length}` };
    },
  };
  return { kinds, provider };
}

async function seat() {
  vi.stubEnv("APP_HOST", "https://diveday.example");
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("demo trip missing");
  const outcome = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Nora Quinn",
    email: "nora.moved@dive.day",
  });
  if (!outcome.ok) throw new Error(`booking failed: ${outcome.reason}`);
  const [row] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(eq(bookings.id, outcome.bookingId));
  if (!row) throw new Error("booking missing");
  return { db, shop, tripId: trip.id, bookingId: outcome.bookingId, personId: row.personId };
}

const correctEmail = (personId: string) => (executor: typeof ctx.db | Executor) =>
  executor
    .update(peopleWithRemoved)
    .set({ email: "corrected@dive.day" })
    .where(eq(peopleWithRemoved.id, personId));

type Executor = Parameters<Parameters<typeof withRacingStatement>[2]>[0];

const deliveriesOf = (recordId: string) =>
  ctx.db
    .select({ channel: waiverDeliveries.channel })
    .from(waiverDeliveries)
    .where(eq(waiverDeliveries.waiverRecordId, recordId));

describe("a seat that changes while its release is being sent", () => {
  it("sends nothing to an address corrected since it was read", async () => {
    const { db, shop, bookingId, personId } = await seat();
    const { kinds, provider } = mail();
    const racing = withRacingStatement(db, /from "bookings"/, correctEmail(personId), 2);
    expect(await issueAndDeliverWaiver(racing, shop.id, bookingId, { provider })).toEqual({
      ok: false,
      bookingId,
      diverName: null,
      reason: "error",
    });
    expect(kinds).toEqual([]);
  });

  it("mails no thread link for a seat given up before the link is made", async () => {
    const { db, shop, bookingId } = await seat();
    const { kinds, provider } = mail();
    const racing = withRacingStatement(
      db,
      /select .*"ends_at".*"contact_typed_by_lead_at".* from "bookings".*for /,
      (executor) =>
        executor.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId)),
    );
    expect(await issueAndDeliverWaiver(racing, shop.id, bookingId, { provider })).toMatchObject({
      ok: false,
      reason: "error",
    });
    expect(kinds).toEqual([]);
    expect(
      await db
        .select({ id: bookingCapabilities.id })
        .from(bookingCapabilities)
        .where(
          and(
            eq(bookingCapabilities.bookingId, bookingId),
            eq(bookingCapabilities.delivered, true),
          ),
        ),
    ).toEqual([]);
  });

  it("texts nobody when the seat's diver has no number", async () => {
    const { db, shop, bookingId } = await seat();
    expect(await issueAndDeliverWaiver(db, shop.id, bookingId, { channel: "sms" })).toMatchObject({
      ok: true,
      delivery: "no_phone",
      token: null,
      textable: false,
    });
  });

  it("says failed, or not needed, for a held seat that moved as its release went", async () => {
    const { db, shop, bookingId, personId } = await seat();
    const seatRead = /select .*"boat_id".* from "bookings"/;
    const corrected = withRacingStatement(db, / for update/, correctEmail(personId));
    expect(await sendReleasesOnceIdentityKnown(corrected, shop.id, [bookingId])).toBe("failed");
    const broken = withRacingStatement(db, seatRead, () => Promise.reject(new Error("offline")));
    expect(await sendReleasesOnceIdentityKnown(broken, shop.id, [bookingId])).toBe("failed");
    const signed = withRacingStatement(db, seatRead, async (executor) => {
      const issued = await issueWaiverRequest(executor, { shopId: shop.id, bookingId });
      if (!issued.ok) throw new Error(`issue failed: ${issued.reason}`);
      await completeWaiver(ctx.db, issued.key, {
        signerName: "Nora Quinn",
        agreed: true,
        medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
      });
    });
    expect(await sendReleasesOnceIdentityKnown(signed, shop.id, [bookingId])).toBe("not_needed");
  });
});

describe("a confirmation and the release it carries", () => {
  it("records no delivery on a release that is no longer the seat's", async () => {
    const { db, shop, bookingId } = await seat();
    const step = await openJoinSignStep(db, shop.id, bookingId);
    if (!step) throw new Error("no sign step");
    expect(
      await settleJoinWaiverDelivery(db, {
        shopId: shop.id,
        bookingId,
        step: { ...step, waiverRecordId: crypto.randomUUID() },
        confirmationSent: true,
      }),
    ).toBeNull();
    expect(await deliveriesOf(step.waiverRecordId)).toEqual([]);
  });

  it("carries no release when the app has no address to link to", async () => {
    const { db, shop, bookingId } = await seat();
    vi.stubEnv("APP_HOST", "");
    const { kinds, provider } = mail();
    expect(await resendConfirmationWithWaiver(db, shop.id, bookingId, provider)).toMatchObject({
      status: "sent",
      carriedSignStep: false,
    });
    expect(kinds).toEqual(["booking_confirmation"]);
  });

  it("carries no release for a seat held as the mail goes, nor when opening it fails", async () => {
    const { db, shop, bookingId } = await seat();
    const { provider } = mail();
    const seatRead = /^select "identity_unconfirmed_at"/;
    const broken = withRacingStatement(db, seatRead, () => Promise.reject(new Error("offline")));
    expect(await resendConfirmationWithWaiver(broken, shop.id, bookingId, provider)).toMatchObject({
      status: "sent",
      carriedSignStep: false,
    });
    const held = withRacingStatement(db, seatRead, (executor) =>
      executor
        .update(bookings)
        .set({ identityUnconfirmedAt: nowDate() })
        .where(eq(bookings.id, bookingId)),
    );
    expect(await resendConfirmationWithWaiver(held, shop.id, bookingId, provider)).toMatchObject({
      status: "sent",
      carriedSignStep: false,
    });
  });

  it("never records a release as emailed when a lead-typed address kept it out of the mail", async () => {
    const { db, shop, bookingId } = await seat();
    const step = await openJoinSignStep(db, shop.id, bookingId);
    if (!step) throw new Error("no sign step");
    await db
      .update(bookings)
      .set({ contactTypedByLeadAt: nowDate(), claimedAt: null })
      .where(eq(bookings.id, bookingId));
    const { kinds, provider } = mail();
    expect(await resendConfirmationWithWaiver(db, shop.id, bookingId, provider)).toMatchObject({
      status: "sent",
      carriedSignStep: false,
    });
    expect(kinds).toEqual(["booking_confirmation"]);
    expect(await deliveriesOf(step.waiverRecordId)).toEqual([]);
  });

  it("still finishes a claimed seat whose Sign step could not open", async () => {
    const { db, shop, bookingId } = await seat();
    const broken = withRacingStatement(db, /^select "identity_unconfirmed_at"/, () =>
      Promise.reject(new Error("offline")),
    );
    await expect(confirmClaimedSeat(broken, shop.id, bookingId)).resolves.toBeUndefined();
  });
});

describe("a release with no seat", () => {
  async function diver(dateOfBirth: string | null = null) {
    const person = await insertPerson(ctx.db, ctx.shop.id, {
      fullName: "Unscheduled Diver",
      email: "unscheduled.moved@dive.day",
      dateOfBirth,
    });
    return person.id;
  }

  it("sends nothing to an address corrected since it was read", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    const personId = await diver();
    const { kinds, provider } = mail();
    const racing = withRacingStatement(ctx.db, / for no key update/, correctEmail(personId));
    expect(
      await issueAndDeliverPersonWaiver(racing, ctx.shop.id, personId, { provider }),
    ).toMatchObject({ ok: false, diverName: "Unscheduled Diver", reason: "error" });
    expect(kinds).toEqual([]);
  });

  it("hands over no counter link when it cannot say who copied it", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    const personId = await diver();
    await expect(
      issueAndDeliverPersonWaiver(ctx.db, ctx.shop.id, personId, {
        channel: "link",
        actorPersonId: crypto.randomUUID(),
      }),
    ).rejects.toThrow();
    expect(
      await ctx.db
        .select({ id: activityEvents.id })
        .from(activityEvents)
        .where(eq(activityEvents.subjectPersonId, personId)),
    ).toEqual([]);
  });

  it("puts the desk's guardian check for a minor on the trail, naming the link", async () => {
    vi.stubEnv("APP_HOST", "https://diveday.example");
    const personId = await diver("2015-03-01");
    const actorPersonId = await shopStaffer(ctx.db, ctx.shop.id);
    expect(
      await issueAndDeliverPersonWaiver(ctx.db, ctx.shop.id, personId, {
        channel: "link",
        actorPersonId,
        guardianPresent: true,
      }),
    ).toMatchObject({ ok: true, delivery: "link_only" });
    const [link] = await ctx.db
      .select({ id: capabilities.id })
      .from(capabilities)
      .where(eq(capabilities.purpose, "waiver_link"));
    const trail = await ctx.db
      .select({ params: activityEvents.params })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.subjectPersonId, personId),
          eq(activityEvents.code, "waiver_counter_guardian_confirmed"),
        ),
      );
    expect(trail).toEqual([{ params: expect.objectContaining({ link: link?.id }) }]);
  });

  it("says the app has no address rather than claiming a link went", async () => {
    vi.stubEnv("APP_HOST", "");
    const personId = await diver();
    const actorPersonId = await shopStaffer(ctx.db, ctx.shop.id);
    for (const options of [{ channel: "link", actorPersonId } as const, {}]) {
      expect(
        await issueAndDeliverPersonWaiver(ctx.db, ctx.shop.id, personId, options),
      ).toMatchObject({ ok: true, delivery: "no_app_origin" });
    }
  });

  it("rescues no dead link for a minor whose address the party's lead typed", async () => {
    const { db, shop, tripId } = await seat();
    const personId = await diver("2015-03-01");
    const issued = await issueWaiverRequest(db, { shopId: shop.id, personId });
    if (!issued.ok || issued.key.kind !== "release") throw new Error("expected a release link");
    const booking = await insertBooking(db, { shopId: shop.id, tripId, personId });
    await db
      .update(bookings)
      .set({ contactTypedByLeadAt: nowDate() })
      .where(eq(bookings.id, booking.id));
    const after = new Date(issued.key.expiresAt.getTime() + 1);
    expect(await emailFreshWaiverLink(db, issued.key.token, after)).toBe("unavailable");
  });
});
