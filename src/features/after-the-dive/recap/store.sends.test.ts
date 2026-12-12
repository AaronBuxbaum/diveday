import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { upsertExecutedDive } from "@/db/after-the-dive/executed-dives";
import { createBookingParty } from "@/db/bookings/bookings";
import { recordDiverOwnLocale } from "@/db/people/people";
import {
  bookings,
  notificationDeliveries,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import { createTrip, listStaff } from "@/db/trips/trips";
import { toDiverLocale } from "@/i18n/settings";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { fakeCourtesy, fakeEmail, fakeSms } from "@/test/fakes";
import { sendDueRecaps, sendTripRecaps } from "@/test/words-wiring";
import { pauseTripRecapAutoSend, unpauseTripRecapAutoSend } from "./recap-send.store";
import { getRecapPageData } from "./store";

import { recapFixtureContext } from "./store.test-support";

const ORIGIN = "https://diveday.test";

const recapContext = (
  source: Awaited<ReturnType<typeof seededShopContext>> = ctx,
  diver?: { fullName: string; email: string },
) => recapFixtureContext(source, diver);

const rowsFor = (db: Awaited<ReturnType<typeof recapContext>>["db"], bookingId: string) =>
  db.select().from(notificationDeliveries).where(eq(notificationDeliveries.bookingId, bookingId));

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

describe("sendDueRecaps", () => {
  /**
   * The cron has no request to negotiate from, but the diver may have told us
   * first-hand on a request of their own — and their language outranks the
   * shop's default (docs ADR 20260731-per-person-notification-locale). This is
   * Ingrid's case exactly: a German diver at a Spanish-speaking shop.
   */
  it("sends the recap in the diver's own recorded language, not the shop's", async () => {
    const { db, shop, bookingId, afterTrip } = await recapContext();
    const opts = () => ({
      now: afterTrip,
      emailProvider: fakeEmail().provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });

    // With nothing recorded, the shop's locale answers exactly as before.
    const shopOnly = fakeEmail();
    await sendDueRecaps(db, { ...opts(), emailProvider: shopOnly.provider });
    const beforeMine = shopOnly.sent.filter(
      (n) => n.kind === "trip_recap" && n.bookingId === bookingId,
    );
    expect(beforeMine).toHaveLength(1);
    expect(beforeMine[0]).toMatchObject({ locale: toDiverLocale(shop.defaultLocale) });

    // Now the diver has told us, first-hand, that they read Spanish.
    await db.delete(notificationDeliveries).where(eq(notificationDeliveries.bookingId, bookingId));
    const [person] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, bookingId))
      .limit(1);
    if (!person) throw new Error("booking has no person");
    await recordDiverOwnLocale(db, {
      shopId: shop.id,
      personId: person.personId,
      locale: "es-ES",
    });

    const own = fakeEmail();
    await sendDueRecaps(db, { ...opts(), emailProvider: own.provider });
    const mine = own.sent.filter((n) => n.kind === "trip_recap" && n.bookingId === bookingId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ locale: "es-ES" });
  });

  /**
   * The email carries the same fly-safe instant the after-state renders:
   * counted from the last exit the crew recorded, by the
   * fixed hours (`DEFAULT_FLY_SAFE_HOURS`) — and nothing at all when nothing was recorded and the
   * scheduled return is what the clock would have to guess from.
   */
  it("carries when the diver may fly, counted from the last recorded exit by the fixed hours", async () => {
    const { db, shop, reef, bookingId, afterTrip } = await recapContext();
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("no staff");
    const lastExit = new Date(reef.endsAt.getTime() - 30 * 60 * 1000);
    for (const [diveNumber, exitedAt] of [
      [1, new Date(lastExit.getTime() - 2 * 60 * 60 * 1000)],
      [2, lastExit],
    ] as const) {
      const recorded = await upsertExecutedDive(db, {
        shopId: shop.id,
        tripId: reef.id,
        diveNumber,
        enteredAt: new Date(exitedAt.getTime() - 45 * 60 * 1000),
        exitedAt,
        recordedByPersonId: staff.person.id,
      });
      expect(recorded.ok).toBe(true);
    }
    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    const mine = email.sent.find((n) => n.kind === "trip_recap" && n.bookingId === bookingId);
    if (mine?.kind !== "trip_recap") throw new Error("recap notification missing");
    expect(mine.flySafe).toEqual({
      from: new Date(lastExit.getTime() + 24 * 60 * 60 * 1000),
      hours: 24,
      basis: "repetitive",
      reason: "dives_recorded",
      anchor: "last_dive",
    });

    // The page reads the same answer off the same rows.
    const data = await getRecapPageData(db, bookingId);
    expect(data?.flySafe).toEqual(mine.flySafe);
  });

  /**
   * **A departure past no-decompression limits gets no flying sentence**
   * (H-20260916-may-diveday-assert-about): the email and the page both say nothing, rather
   * than the recreational interval beside DAN's name.
   */
  it("says nothing about flying after a departure the shop marked past no-decompression limits", async () => {
    const { db, shop, reef, bookingId, afterTrip } = await recapContext();
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("no staff");
    const exitedAt = new Date(reef.endsAt.getTime() - 30 * 60 * 1000);
    await upsertExecutedDive(db, {
      shopId: shop.id,
      tripId: reef.id,
      diveNumber: 1,
      enteredAt: new Date(exitedAt.getTime() - 45 * 60 * 1000),
      exitedAt,
      recordedByPersonId: staff.person.id,
    });
    await db
      .update(tripsWithDeleted)
      .set({ exceedsNoDecoLimits: true })
      .where(eq(tripsWithDeleted.id, reef.id));
    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    const mine = email.sent.find((n) => n.kind === "trip_recap" && n.bookingId === bookingId);
    if (mine?.kind !== "trip_recap") throw new Error("recap notification missing");
    expect(mine.flySafe ?? null).toBeNull();
    expect((await getRecapPageData(db, bookingId))?.flySafe ?? null).toBeNull();
  });

  /**
   * **The regression test the per-booking memo exists for**.
   *
   * "Dived on an earlier day" is a fact about a *person*, so two divers on one
   * boat may honestly read different hours. `flySafeByTrip` — one entry per
   * departure, which is what this was before — passes every single-diver case
   * in this file and quietly hands both divers whichever answer happened to be
   * computed first.
   */
  it("gives two divers on one boat their own fly-safe answer, and the page agrees with each", async () => {
    const { db, shop, reef, bookingId, afterTrip } = await recapContext();
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("no staff");

    // A second diver on the same reef boat, who also dived here yesterday.
    const alsoToday = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: reef.id,
        fullName: "Sam Secondday",
        email: "recap-sam@example.com",
      },
    ]);
    if (!alsoToday.ok) throw new Error(`booking failed: ${alsoToday.reason}`);
    const samBookingId = alsoToday.bookings[0].bookingId;

    const yesterdayStart = new Date(reef.startsAt.getTime() - 20 * 60 * 60 * 1000);
    const yesterday = await createTrip(db, {
      shopId: shop.id,
      title: "Yesterday's single tank",
      startsAt: yesterdayStart,
      endsAt: new Date(yesterdayStart.getTime() + 4 * 60 * 60 * 1000),
      capacity: 6,
      plannedDives: 1,
    });
    if (!yesterday) throw new Error("createTrip refused yesterday's departure");
    // Inserted rather than booked: `createBookingParty` refuses a departure
    // that has already sailed, which yesterday's has.
    await db
      .insert(bookings)
      .values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: yesterday.id,
        personId: alsoToday.bookings[0].personId,
      })
      .returning();
    const yesterdayDive = await upsertExecutedDive(db, {
      shopId: shop.id,
      tripId: yesterday.id,
      diveNumber: 1,
      exitedAt: new Date(yesterdayStart.getTime() + 2 * 60 * 60 * 1000),
      recordedByPersonId: staff.person.id,
    });
    expect(yesterdayDive.ok).toBe(true);

    // Today: one tank for everybody aboard. On its own that reads *single*.
    const lastExit = new Date(reef.endsAt.getTime() - 30 * 60 * 1000);
    const todayDive = await upsertExecutedDive(db, {
      shopId: shop.id,
      tripId: reef.id,
      diveNumber: 1,
      exitedAt: lastExit,
      recordedByPersonId: staff.person.id,
    });
    expect(todayDive.ok).toBe(true);
    await db
      .update(tripsWithDeleted)
      .set({ plannedDives: 1 })
      .where(eq(tripsWithDeleted.id, reef.id));

    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    const flySafeFor = (id: string) => {
      const sent = email.sent.find((n) => n.kind === "trip_recap" && n.bookingId === id);
      if (sent?.kind !== "trip_recap") throw new Error(`no recap for ${id}`);
      return sent.flySafe;
    };

    // Rae's first day in the water: 18 hours, the single-dive figure.
    expect(flySafeFor(bookingId)).toEqual({
      from: new Date(lastExit.getTime() + 18 * 60 * 60 * 1000),
      hours: 18,
      basis: "single",
      reason: "one_dive",
      anchor: "last_dive",
    });
    // Sam's second: DAN's clause covers multiple days, so 24 from the same exit.
    // `earlier_day`, not merely `repetitive`: it is what makes Sam's sentence
    // explain itself, and Rae's not.
    expect(flySafeFor(samBookingId)).toEqual({
      from: new Date(lastExit.getTime() + 24 * 60 * 60 * 1000),
      hours: 24,
      basis: "repetitive",
      reason: "earlier_day",
      anchor: "last_dive",
    });

    // And the page agrees with the email about each diver — the invariant that
    // survives the rekey. It was never that a boat agrees with itself.
    for (const id of [bookingId, samBookingId]) {
      expect((await getRecapPageData(db, id))?.flySafe).toEqual(flySafeFor(id));
    }
  });

  it("does not credit a diver for a day they canceled or never showed", async () => {
    // The two booking statuses that leave an active row on a departure the
    // diver spent ashore. Crediting either would hand them the longer wait for
    // nothing.
    for (const status of ["cancelled", "no_show"] as const) {
      // Each pass on a database of its own: the first leaves yesterday's
      // departure and today's recorded dive behind.
      const { db, shop, reef, bookingId, afterTrip } = await recapContext(
        status === "cancelled" ? ctx : await seededShopContext(),
      );
      const [staff] = await listStaff(db, shop.id);
      if (!staff) throw new Error("no staff");
      const yesterdayStart = new Date(reef.startsAt.getTime() - 20 * 60 * 60 * 1000);
      const yesterday = await createTrip(db, {
        shopId: shop.id,
        title: "Yesterday's single tank",
        startsAt: yesterdayStart,
        endsAt: new Date(yesterdayStart.getTime() + 4 * 60 * 60 * 1000),
        capacity: 6,
        plannedDives: 1,
      });
      if (!yesterday) throw new Error("createTrip refused yesterday's departure");
      const [rae] = await db
        .select({ personId: bookings.personId })
        .from(bookings)
        .where(eq(bookings.id, bookingId));
      if (!rae) throw new Error("today’s booking missing");
      // Inserted rather than booked: `createBookingParty` refuses a departure
      // that has already sailed, which yesterday's has.
      await db.insert(bookings).values({
        bookedAs: "diver",
        shopId: shop.id,
        tripId: yesterday.id,
        personId: rae.personId,
        status,
      });
      const recorded = await upsertExecutedDive(db, {
        shopId: shop.id,
        tripId: yesterday.id,
        diveNumber: 1,
        exitedAt: new Date(yesterdayStart.getTime() + 2 * 60 * 60 * 1000),
        recordedByPersonId: staff.person.id,
      });
      expect(recorded.ok).toBe(true);

      const lastExit = new Date(reef.endsAt.getTime() - 30 * 60 * 1000);
      const todayDive = await upsertExecutedDive(db, {
        shopId: shop.id,
        tripId: reef.id,
        diveNumber: 1,
        exitedAt: lastExit,
        recordedByPersonId: staff.person.id,
      });
      expect(todayDive.ok).toBe(true);
      await db
        .update(tripsWithDeleted)
        .set({ plannedDives: 1 })
        .where(eq(tripsWithDeleted.id, reef.id));

      expect((await getRecapPageData(db, bookingId))?.flySafe, status).toMatchObject({
        basis: "single",
        hours: 18,
      });
      void afterTrip;
    }
  });

  it("sends the recap after the minimum delay, records it, and is a no-op on a second run", async () => {
    const { db, bookingId, afterTrip } = await recapContext();
    const email = fakeEmail();
    const opts = {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    };

    await sendDueRecaps(db, opts);
    const mine = email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId);
    expect(mine).toHaveLength(1);
    expect(mine[0].kind).toBe("trip_recap");
    if (mine[0].kind === "trip_recap") {
      expect(mine[0].recapUrl).toContain(`${ORIGIN}/recap/`);
    }
    const rows = await rowsFor(db, bookingId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "trip_recap", status: "sent" });

    await sendDueRecaps(db, opts);
    expect(email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId)).toHaveLength(1);
    expect(await rowsFor(db, bookingId)).toHaveLength(1);
  });

  it("sends nothing before the trip departs", async () => {
    const { db, reef, bookingId } = await recapContext();
    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: new Date(reef.endsAt.getTime() - 60 * 60 * 1000),
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    expect(email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId)).toHaveLength(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);
  });

  it("holds the recap for four hours after the trip ends", async () => {
    const { db, reef, bookingId } = await recapContext();
    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: new Date(reef.endsAt.getTime() + 3 * 60 * 60 * 1000 + 59 * 60 * 1000),
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    expect(email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId)).toHaveLength(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);
  });

  it("lets staff send only the selected eligible departure's outstanding recaps", async () => {
    const { db, shop, reef, bookingId, afterTrip } = await recapContext();
    const email = fakeEmail();
    const result = await sendTripRecaps(db, {
      shopId: shop.id,
      tripId: reef.id,
      options: {
        now: afterTrip,
        emailProvider: email.provider,
        smsProvider: fakeSms().provider,
        appOrigin: ORIGIN,
      },
    });
    const selectedBookingIds = (
      await db
        .select({ id: bookings.id })
        .from(bookings)
        .where(
          and(
            eq(bookings.shopId, shop.id),
            eq(bookings.tripId, reef.id),
            ne(bookings.status, "cancelled"),
            ne(bookings.status, "no_show"),
          ),
        )
    )
      .map((row) => row.id)
      .sort();
    const sentBookingIds = email.sent
      .flatMap((notification) => ("bookingId" in notification ? [notification.bookingId] : []))
      .sort();

    expect(result).toMatchObject({ ok: true, summary: { sent: selectedBookingIds.length } });
    expect(sentBookingIds).toEqual(selectedBookingIds);
    expect(sentBookingIds).toContain(bookingId);
  });

  it("allows staff to send recaps immediately without waiting for the four-hour delay", async () => {
    const { db, shop, reef, bookingId } = await recapContext();
    const email = fakeEmail();
    const result = await sendTripRecaps(db, {
      shopId: shop.id,
      tripId: reef.id,
      options: {
        now: new Date(reef.endsAt.getTime() + 10 * 60 * 1000), // 10 minutes after endsAt
        emailProvider: email.provider,
        smsProvider: fakeSms().provider,
        appOrigin: ORIGIN,
      },
    });
    expect(result.ok).toBe(true);
    expect(email.sent.some((n) => "bookingId" in n && n.bookingId === bookingId)).toBe(true);
  });

  it("skips automatic sending when paused", async () => {
    const { db, shop, reef, bookingId, afterTrip } = await recapContext();
    await pauseTripRecapAutoSend(db, shop.id, reef.id);
    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    expect(email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId)).toHaveLength(0);
  });

  it("unpauses automatic sending setting autoSendAt to the later of original time and 1 hour after unpause", async () => {
    const { db, shop, reef, bookingId } = await recapContext();
    await pauseTripRecapAutoSend(db, shop.id, reef.id);

    // Unpause early (1 hour after trip ends, so original 4-hour mark is later)
    const earlyUnpause = new Date(reef.endsAt.getTime() + 1 * 60 * 60 * 1000);
    const unpauseResult = await unpauseTripRecapAutoSend(db, shop.id, reef.id, earlyUnpause);
    expect(unpauseResult.ok).toBe(true);
    expect(unpauseResult.autoSendAt?.getTime()).toBe(reef.endsAt.getTime() + 4 * 60 * 60 * 1000);

    // Unpause late (14 hours after trip ends — 8 AM next morning, inside the
    // send window — so unpause + 1h = 15h is later)
    const lateUnpause = new Date(reef.endsAt.getTime() + 14 * 60 * 60 * 1000);
    const lateResult = await unpauseTripRecapAutoSend(db, shop.id, reef.id, lateUnpause);
    expect(lateResult.ok).toBe(true);
    expect(lateResult.autoSendAt?.getTime()).toBe(lateUnpause.getTime() + 1 * 60 * 60 * 1000);

    // At 14h30m (before unpause + 1h), auto send should not trigger
    const emailBefore = fakeEmail();
    await sendDueRecaps(db, {
      now: new Date(reef.endsAt.getTime() + 14.5 * 60 * 60 * 1000),
      emailProvider: emailBefore.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    expect(
      emailBefore.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId),
    ).toHaveLength(0);

    // At 15h06m (after unpause + 1h), auto send triggers
    const emailAfter = fakeEmail();
    await sendDueRecaps(db, {
      now: new Date(reef.endsAt.getTime() + 15.1 * 60 * 60 * 1000),
      emailProvider: emailAfter.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    expect(
      emailAfter.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId),
    ).toHaveLength(1);
  });

  it("never sends a recap to a no-show — they never dived (Codex finding)", async () => {
    const { db, bookingId, afterTrip } = await recapContext();
    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingId));
    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    expect(email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId)).toHaveLength(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);
  });

  it("records not_configured when there is no app origin to build the link", async () => {
    const { db, bookingId, afterTrip } = await recapContext();
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: fakeEmail().provider,
      smsProvider: fakeSms().provider,
      appOrigin: null,
    });
    const rows = await rowsFor(db, bookingId);
    expect(rows[0]?.status).toBe("not_configured");
  });

  it("carries a working per-send unsubscribe link (Leo — self-serve email unsubscribe)", async () => {
    const { db, bookingId, afterTrip } = await recapContext();
    const email = fakeEmail();
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    const mine = email.sent.find((n) => n.kind === "trip_recap" && n.bookingId === bookingId);
    if (mine?.kind !== "trip_recap") throw new Error("recap notification missing");
    expect(mine.unsubscribeUrl).toContain(`${ORIGIN}/unsubscribe/`);
  });

  it("skips the email (falling back to SMS) for a diver who opted out of courtesy email", async () => {
    const { db, bookingId, afterTrip } = await recapContext();
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "recap-rae@example.com"));
    await db
      .update(peopleWithRemoved)
      .set({ courtesyEmailOptOutAt: new Date("2026-07-20T00:00:00.000Z"), phone: "+13055557777" })
      .where(eq(peopleWithRemoved.id, person.id));
    const email = fakeEmail();
    const sms = fakeSms({ status: "sent", providerMessageId: "SM_recap_optout" });
    const summary = await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: sms.provider,
      appOrigin: ORIGIN,
    });
    expect(email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId)).toHaveLength(0);
    expect(sms.sent.filter((m) => m.to === "+13055557777")).toHaveLength(1);
    expect(summary.optedOut).toBe(0);
  });

  it("counts, but does not record a failure, for an opted-out diver with no phone to fall back to", async () => {
    const { db, bookingId, afterTrip } = await recapContext();
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "recap-rae@example.com"));
    await db
      .update(peopleWithRemoved)
      .set({ courtesyEmailOptOutAt: new Date("2026-07-20T00:00:00.000Z") })
      .where(eq(peopleWithRemoved.id, person.id));
    const email = fakeEmail();
    const summary = await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: ORIGIN,
    });
    expect(email.sent.filter((n) => "bookingId" in n && n.bookingId === bookingId)).toHaveLength(0);
    expect(summary.optedOut).toBe(1);
    expect(summary.failed).toBe(0);
    expect(await rowsFor(db, bookingId)).toHaveLength(0);
  });

  it("texts a phone-only diver the recap link", async () => {
    const { db, bookingId, afterTrip } = await recapContext();
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "recap-rae@example.com"));
    await db
      .update(peopleWithRemoved)
      .set({ email: null, phone: "+13055557777" })
      .where(eq(peopleWithRemoved.id, person.id));
    const sms = fakeSms({ status: "sent", providerMessageId: "SM_recap" });
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: fakeEmail().provider,
      smsProvider: sms.provider,
      appOrigin: ORIGIN,
    });
    const mine = sms.sent.filter((m) => m.to === "+13055557777");
    expect(mine).toHaveLength(1);
    expect(mine[0].body).toContain(`${ORIGIN}/recap/`);
    const rows = await rowsFor(db, bookingId);
    expect(rows[0]).toMatchObject({ status: "sent", providerMessageId: "SM_recap" });
  });

  it("sends the recap over the shop's own WhatsApp when it has connected one", async () => {
    const { db, shop, bookingId, afterTrip } = await recapContext();
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.email, "recap-rae@example.com"));
    await db
      .update(peopleWithRemoved)
      .set({ email: null, phone: "+13055557777" })
      .where(eq(peopleWithRemoved.id, person.id));

    const sms = fakeSms();
    const { sent, provider: whatsapp } = fakeCourtesy({
      status: "sent",
      providerMessageId: "wamid.recap",
    });

    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: fakeEmail().provider,
      smsProvider: sms.provider,
      whatsAppProviders: new Map([[shop.id, whatsapp]]),
      appOrigin: ORIGIN,
    });

    const mine = sent.filter((m) => m.to === "+13055557777");
    expect(mine).toHaveLength(1);
    expect(mine[0].body).toContain(`${ORIGIN}/recap/`);
    expect(sms.sent.filter((m) => m.to === "+13055557777")).toHaveLength(0);
    const rows = await rowsFor(db, bookingId);
    expect(rows[0]).toMatchObject({ status: "sent", providerMessageId: "wamid.recap" });
  });
});

/**
 * **A recap four hours after a night dive lands at 3 AM, in every zone.**
 *
 * The demo shop's own board carries a 7:30–11:00 PM night dive, so this is not
 * an edge case some market avoids — it is any shop that dives after dark. And
 * the daily reminder batch was worse: a fixed 14:00 UTC pass reached Singapore
 * at 22:00, Sydney at midnight, and Fiji at 03:00, every day.
 *
 * Held, never dropped. A recap is due from `endsAt + 4h` onwards with no upper
 * bound, so the condition stays true until the hourly pass next runs inside the
 * shop's own hours.
 */
describe("recaps against the shop's civil hours", () => {
  /** The reef boat ties up at 6 PM local, so its recap comes due at 11 PM. */
  async function nightContext() {
    const ctx = await recapContext();
    return { ...ctx, afterTrip: new Date(ctx.reef.endsAt.getTime() + 5 * 60 * 60 * 1000) };
  }

  it("holds a recap that comes due in the middle of the night", async () => {
    const { db, bookingId, afterTrip } = await nightContext();

    const summary = await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: fakeEmail().provider,
      smsProvider: fakeSms().provider,
      appOrigin: "https://dive.day",
    });

    expect(summary.sent).toBe(0);
    // Held, not skipped: the two mean opposite things to whoever reads the log.
    expect(summary.held).toBeGreaterThan(0);
    // And nothing was recorded, so the diver has not silently lost their recap.
    expect(await rowsFor(db, bookingId)).toHaveLength(0);
  });

  it("sends the same recap once the window opens, without a second cadence firing", async () => {
    const { db, bookingId, afterTrip } = await nightContext();
    const email = fakeEmail();

    // The overnight pass holds it...
    await sendDueRecaps(db, {
      now: afterTrip,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: "https://dive.day",
    });
    // ...and the pass after breakfast sends it. Nine hours on from 11 PM local.
    const morning = new Date(afterTrip.getTime() + 9 * 60 * 60 * 1000);
    const summary = await sendDueRecaps(db, {
      now: morning,
      emailProvider: email.provider,
      smsProvider: fakeSms().provider,
      appOrigin: "https://dive.day",
    });

    // Counted on the booking, not on the run: the morning pass sweeps every
    // shop, and by then the rest of the seeded board is due too.
    expect(summary.sent).toBeGreaterThan(0);
    expect(summary.held).toBe(0);
    // Exactly one delivery row: holding must not have queued a second copy.
    expect(await rowsFor(db, bookingId)).toHaveLength(1);
  });
});
