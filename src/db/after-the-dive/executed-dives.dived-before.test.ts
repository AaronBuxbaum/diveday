import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recordCrewRollCall, recordRollCall } from "@/db/boarding/manifests";
import { createBookingParty } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  bookingArrivalEvents,
  bookings,
  executedDives,
  peopleWithRemoved,
  personRoles,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { checkInBooking } from "@/features/boarding/check-in/store";
import { markBookingNoShow } from "@/features/boarding/no-show";
import { DEFAULT_FLY_SAFE_HOURS, flySafeFrom } from "@/lib/safety/fly-safe";
import { HOUR_MS, MINUTE_MS, nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext, seededShopContext } from "@/test/db";
import { insertCard, insertRoles, insertShop, insertTripAssignment } from "@/test/rows";
import {
  diveDaysBefore,
  listExecutedDives,
  peopleWhoDivedBefore,
  upsertExecutedDive,
} from "./executed-dives";

const fileCtx = fileScopedShopContext();

/**
 * `peopleWhoDivedBefore` answers the "multiple days of diving" half of DAN's
 * 18-hour preflight clause for a whole boat at once. Every case
 * below is a row it must *not* count — the false positives are the ones that
 * matter, because each hands a diver a longer wait for a day they did not
 * spend in the water.
 */
describe("peopleWhoDivedBefore", () => {
  /**
   * Two departures a day apart, one diver aboard both, with a dive recorded on
   * the earlier one. `after` is the one being asked about.
   */
  async function twoDays(gapHours = 20, options: { logDive?: boolean; fresh?: boolean } = {}) {
    // `fresh` for a test that builds this more than once: each build must not
    // see the one before it.
    const { db, shop } = options.fresh ? await seededShopContext() : fileCtx;
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    if (!owner) throw new Error("fixture needs the seeded owner");
    const base = new Date("2026-07-25T13:00:00.000Z");
    const departure = async (title: string, startsAt: Date) => {
      const trip = await createTrip(db, {
        shopId: shop.id,
        title,
        startsAt,
        endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
        capacity: 6,
        plannedDives: 1,
      });
      if (!trip) throw new Error(`createTrip refused ${title}`);
      return trip;
    };
    const before = await departure("Yesterday", new Date(base.getTime() - gapHours * HOUR_MS));
    const after = await departure("Today", base);
    const seat = async (tripId: string) => {
      const party = await createBookingParty(db, [
        {
          actor: "staff",
          shopId: shop.id,
          tripId,
          fullName: "Nadia Twoday",
          email: "nadia-twoday@example.com",
        },
      ]);
      if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
      return party.bookings[0];
    };
    const earlierBooking = await seat(before.id);
    const laterBooking = await seat(after.id);
    // Same person on both departures — `createBookingParty` matches on email.
    expect(earlierBooking.personId).toBe(laterBooking.personId);
    if (options.logDive !== false) {
      const recorded = await upsertExecutedDive(db, {
        shopId: shop.id,
        tripId: before.id,
        diveNumber: 1,
        exitedAt: new Date(before.startsAt.getTime() + 2 * HOUR_MS),
        recordedByPersonId: owner.id,
      });
      expect(recorded.ok).toBe(true);
    }
    const ask = () =>
      peopleWhoDivedBefore(db, shop.id, [laterBooking.personId], after.startsAt, shop.timezone);
    return { db, shop, owner, before, after, personId: laterBooking.personId, earlierBooking, ask };
  }

  /** A second tenant, for the scoping probes. */
  async function otherShop(db: AppDb) {
    const rows = [
      await insertShop(db, {
        name: "Other Reef",
        slug: "other-reef-flysafe",
        timezone: "America/New_York",
      }),
    ];
    if (!rows[0]) throw new Error("other shop insert failed");
    return rows;
  }

  it("counts a dive on an earlier departure inside the window", async () => {
    const { personId, ask } = await twoDays();
    expect([...(await ask())]).toEqual([personId]);
  });

  it("counts local days, so schedule drift around 24 hours cannot decide the answer", async () => {
    // The reason this counts days rather than hours. Consecutive departures at
    // the same clock time are *exactly* 24 hours apart, and a boat that leaves
    // fifteen minutes early for the tide is 24h15m — so an hours window let the
    // tide decide the answer. All three of these are the day before.
    for (const gap of [23, 24, 25]) {
      expect((await (await twoDays(gap, { fresh: true })).ask()).size, `${gap}h`).toBe(1);
    }
  });

  it("reaches back the whole window and stops", async () => {
    // Two local days: the day before and the one before that are dive days,
    // three days back is a holiday rather than a surface interval. 70 hours
    // rather than a round 96 on purpose — it sits *inside* the query's own
    // coarse bound, so it is the calendar comparison that has to refuse it.
    expect((await (await twoDays(24, { fresh: true })).ask()).size, "1 day").toBe(1);
    expect((await (await twoDays(48, { fresh: true })).ask()).size, "2 days").toBe(1);
    expect((await (await twoDays(70, { fresh: true })).ask()).size, "3 days").toBe(0);
  });

  it("counts the morning boat for the afternoon one", async () => {
    // `flySafeFrom` sees only its own departure's dives, so without this a
    // diver who took one tank at 9 and another at 3 reads the single-dive wait
    // for the afternoon boat. One calendar day, and still two dives.
    expect((await (await twoDays(6)).ask()).size).toBe(1);
  });

  /**
   * **A decompression boat earlier in the day silences the later one's figure**
   * (H-20260916-may-diveday-assert-about). DAN gives no preflight number after a
   * dive that took stops, so a morning boat the shop marked past
   * no-decompression limits leaves the afternoon recap with nothing to quote,
   * even though the afternoon boat is not marked itself.
   */
  it("reports a flagged morning boat for the unflagged afternoon one, and flySafeFrom goes quiet", async () => {
    const ctx = await twoDays(6);
    await ctx.db
      .update(tripsWithDeleted)
      .set({ exceedsNoDecoLimits: true })
      .where(eq(tripsWithDeleted.id, ctx.before.id));
    const days = await diveDaysBefore(
      ctx.db,
      ctx.shop.id,
      [ctx.personId],
      ctx.after.startsAt,
      ctx.shop.timezone,
    );
    expect([...days.dived]).toEqual([ctx.personId]);
    expect([...days.decompression]).toEqual([ctx.personId]);
    const afternoon = {
      executedDives: [],
      plannedDives: 1,
      endsAt: ctx.after.endsAt,
      divedRecently: days.dived.has(ctx.personId),
      exceedsNoDecoLimits: false,
      now: new Date(ctx.after.startsAt.getTime() + 8 * HOUR_MS),
      hours: DEFAULT_FLY_SAFE_HOURS,
    };
    expect(flySafeFrom(afternoon)).not.toBeNull();
    expect(
      flySafeFrom({ ...afternoon, decompressionRecently: days.decompression.has(ctx.personId) }),
    ).toBeNull();
  });

  it("reports no decompression day when the earlier boat was not flagged", async () => {
    const ctx = await twoDays(6);
    const days = await diveDaysBefore(
      ctx.db,
      ctx.shop.id,
      [ctx.personId],
      ctx.after.startsAt,
      ctx.shop.timezone,
    );
    expect(days.dived.size).toBe(1);
    expect(days.decompression.size).toBe(0);
  });

  it("counts a departure the crew never logged a dive on", async () => {
    // Crews do not reliably log; `flySafeFrom` answers from `planned_dives`
    // for exactly that reason. Requiring a dive row here would let today's
    // boat speak from the plan while yesterday's fell silent, and that fails
    // toward the shorter advice.
    expect((await (await twoDays(24, { logDive: false })).ask()).size).toBe(1);
  });

  it("counts neither this departure's own dives nor a later one's", async () => {
    // Today's tanks are the caller's to count; double-counting them here would
    // make every second dive of a day look like a second day. And a dive the
    // crew has already logged on the *afternoon* boat is not a reason to tell
    // the morning boat's divers they have been at this for days.
    const { db, shop, owner, after, personId } = await twoDays(96);
    const evening = await createTrip(db, {
      shopId: shop.id,
      title: "This evening",
      startsAt: new Date(after.startsAt.getTime() + 6 * HOUR_MS),
      endsAt: new Date(after.startsAt.getTime() + 10 * HOUR_MS),
      capacity: 6,
      plannedDives: 1,
    });
    if (!evening) throw new Error("createTrip refused the evening departure");
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: evening.id,
        fullName: "Nadia Twoday",
        email: "nadia-twoday@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    for (const tripId of [after.id, evening.id]) {
      const recorded = await upsertExecutedDive(db, {
        shopId: shop.id,
        tripId,
        diveNumber: 1,
        exitedAt: new Date(after.startsAt.getTime() + 2 * HOUR_MS),
        recordedByPersonId: owner.id,
      });
      expect(recorded.ok).toBe(true);
    }
    const found = await peopleWhoDivedBefore(
      db,
      shop.id,
      [personId],
      after.startsAt,
      shop.timezone,
    );
    expect(found.size).toBe(0);
  });

  it("does not count a diver who canceled or never showed", async () => {
    // The plain shape, with nothing on the arrival trail — the leg that proves
    // the escape hatch below did not simply delete the exclusion.
    for (const status of ["cancelled", "no_show"] as const) {
      const { db, shop, after, personId, earlierBooking } = await twoDays();
      await db.update(bookings).set({ status }).where(eq(bookings.id, earlierBooking.bookingId));
      const found = await peopleWhoDivedBefore(
        db,
        shop.id,
        [personId],
        after.startsAt,
        shop.timezone,
      );
      expect(found.size, `a ${status} booking is not a dive day`).toBe(0);
    }
  });

  /**
   * Everything the seeded shop demands of a diver before any door may tap them
   * in: a card on file, and a signed release with a clear questionnaire. Both
   * doors below refuse a seat that is not `ready`, so this is shared rather
   * than restated.
   */
  async function clearForTheBoat(
    ctx: Awaited<ReturnType<typeof twoDays>>,
    bookingId: string,
  ): Promise<void> {
    await insertCard(
      ctx.db,
      { shopId: ctx.shop.id, personId: ctx.personId },
      {
        reviewedAt: nowDate(),
        reviewedByPersonId: ctx.personId,
        kind: "level",
        agency: "padi",
        level: "instructor",
        identifier: "C-TWODAY",
        status: "verified",
      },
    );
    const issued = await issueWaiverRequest(ctx.db, { shopId: ctx.shop.id, bookingId });
    if (!issued.ok) throw new Error(`waiver request refused: ${issued.reason}`);
    const signed = await completeWaiver(ctx.db, issued.key, {
      signerName: "Nadia Twoday",
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    if (!signed.ok) throw new Error(`waiver refused: ${signed.reason}`);
  }

  /**
   * **A released seat is not a dive day, whatever the trail says**.
   *
   * This case used to pin the opposite. A standing tokenless `arrived` row
   * outranked `bookings.status = "no_show"`, on the reasoning that a
   * close-of-day sweep would otherwise erase the fact that somebody stood in
   * front of this diver at 06:40. No sweep was ever written and none is
   * coming: `markBookingNoShow` is the only writer of that status, it is one
   * staffer's deliberate tap on one seat, and `checkInBooking` refuses
   * anything but a `booked` seat — so the sighting is always the *older*
   * statement and the escape could only ever let 06:40 beat 07:15.
   *
   * Which is why the case below goes through both real doors rather than
   * setting the status by hand: what is pinned is that the product's own two
   * human statements about one seat are ordered the way a person would order
   * them.
   */
  async function checkInAtTheDesk(
    ctx: Awaited<ReturnType<typeof twoDays>>,
    bookingId: string,
  ): Promise<void> {
    await clearForTheBoat(ctx, bookingId);
    const outcome = await checkInBooking(ctx.db, {
      shopId: ctx.shop.id,
      bookingId,
      recordedByPersonId: ctx.owner.id,
    });
    if (!outcome.ok) {
      // The blockers, not just "not_ready": a fixture that stops being ready
      // because readiness grew a rule is otherwise a silent afternoon.
      const blockers = "blockers" in outcome ? JSON.stringify(outcome.blockers) : "";
      throw new Error(`check-in refused: ${outcome.reason} ${blockers}`);
    }
  }

  it("does not count a seat the desk checked in and then released", async () => {
    // 06:40 and 07:15 on the same seat, both taps a person made. The second
    // one is a staffer looking at the empty space where this diver should be,
    // and it is the newer statement about whether they were here.
    const ctx = await twoDays();
    await checkInAtTheDesk(ctx, ctx.earlierBooking.bookingId);
    const [staffer] = await listStaff(ctx.db, ctx.shop.id);
    if (!staffer) throw new Error("the seeded shop has to have staff to release a seat");
    const released = await markBookingNoShow(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.earlierBooking.bookingId,
      recordedByPersonId: staffer.person.id,
      // Ten minutes after the boat left without them and inside the arrivals
      // window, which is the only span the counter's door exists in.
      now: new Date(ctx.before.startsAt.getTime() + 10 * MINUTE_MS),
    });
    expect(released, "the release has to land for this case to mean anything").toMatchObject({
      ok: true,
    });
    // The mark leaves the sighting standing (`markBookingNoShow` writes no
    // arrival row at all), so this is the escape's exact shape and not a
    // fixture that quietly lost the trail row.
    const trail = await ctx.db
      .select({ status: bookingArrivalEvents.status })
      .from(bookingArrivalEvents)
      .where(eq(bookingArrivalEvents.bookingId, ctx.earlierBooking.bookingId));
    expect(trail.map((row) => row.status)).toEqual(["arrived"]);

    expect((await ctx.ask()).size).toBe(0);
  });

  it("leaves canceled alone even with a standing arrival", async () => {
    // A cancellation is a re-papering of the sale, not a statement about the
    // dock — it lands days later, on a seat somebody really did check in — so
    // it gets none of the escape `no_show` gets.
    const ctx = await twoDays();
    await checkInAtTheDesk(ctx, ctx.earlierBooking.bookingId);
    await ctx.db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, ctx.earlierBooking.bookingId));
    expect((await ctx.ask()).size).toBe(0);
  });

  it("does not count a blown-out departure nobody dived, or a deleted one", async () => {
    for (const strike of ["cancelled", "deleted"] as const) {
      const { db, shop, before, after, personId } = await twoDays(24, { logDive: false });
      await db
        .update(tripsWithDeleted)
        .set(
          strike === "cancelled"
            ? calledOffColumns()
            : { deletedAt: new Date("2026-07-25T09:00:00.000Z") },
        )
        .where(eq(tripsWithDeleted.id, before.id));
      const found = await peopleWhoDivedBefore(
        db,
        shop.id,
        [personId],
        after.startsAt,
        shop.timezone,
      );
      expect(found.size, `a ${strike} departure is not a dive day`).toBe(0);
    }
  });

  it("believes a logged dive over a status changed after the boat ran", async () => {
    // A live `executed_dives` row is affirmative evidence people went in the
    // water; `trips.status` is a column somebody edits afterwards, for a
    // refund or a re-papered charter. Deleting the departure is different —
    // that is staff saying the row should not exist — so it still counts for
    // nobody.
    const { db, shop, before, after, personId } = await twoDays(24);
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, before.id));
    const found = await peopleWhoDivedBefore(
      db,
      shop.id,
      [personId],
      after.startsAt,
      shop.timezone,
    );
    expect(found.size).toBe(1);
  });

  it("still counts a day whose one dive record was struck, but stops vouching for it", async () => {
    // Striking a dive row says that *record* was wrong, not that the boat
    // stayed tied up — so the day still counts, on the booking. What the row no
    // longer does is speak for a departure the shop has since marked something
    // other than `scheduled`; with both gone, nothing is left saying it ran.
    const { db, shop, owner, before, after, personId } = await twoDays();
    const [dive] = await listExecutedDives(db, shop.id, before.id);
    if (!dive) throw new Error("fixture dive missing");
    // Struck straight on the row: no surface removes a logged dive yet.
    await db
      .update(executedDives)
      .set({ deletedAt: nowDate(), deletedByPersonId: owner.id })
      .where(eq(executedDives.id, dive.executed.id));
    const ask = () => peopleWhoDivedBefore(db, shop.id, [personId], after.startsAt, shop.timezone);
    expect((await ask()).size, "the departure still ran").toBe(1);
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, before.id));
    expect((await ask()).size, "and now nothing says it did").toBe(0);
  });

  it("is scoped on both tables of its join, not only the one it reads from", async () => {
    // The join reaches `bookings -> trips`, so a scope on the first alone would leave a path into
    // another tenant's rows. Re-pointing each table's `shop_id` in turn shows both predicates carry
    // weight; the composite key refuses that row, so it is lifted below to probe the read.
    const reassign = {
      trips: (db: AppDb, tripId: string, shopId: string) =>
        db.update(tripsWithDeleted).set({ shopId }).where(eq(tripsWithDeleted.id, tripId)),
      bookings: (db: AppDb, tripId: string, shopId: string) =>
        db.update(bookings).set({ shopId }).where(eq(bookings.tripId, tripId)),
    };
    for (const [table, moveToOtherShop] of Object.entries(reassign)) {
      const { db, shop, before, after, personId } = await twoDays(20, { fresh: true });
      const [other] = await otherShop(db);
      await db.execute(sql`set session_replication_role = replica`);
      await moveToOtherShop(db, before.id, other.id);
      const found = await peopleWhoDivedBefore(
        db,
        shop.id,
        [personId],
        after.startsAt,
        shop.timezone,
      );
      expect(found.size, `${table}.shop_id is not scoped`).toBe(0);
    }
  });

  /**
   * **The roll call outranks a status word written later at a desk**. Both cancel doors check
   * neither the clock nor the roll call, and
   * the no-show tap expires, so "Remove from trip" is what tidies yesterday's
   * boat. A crew member's standing statement at the rail is the better
   * evidence; being wrong this way costs six hours ashore, the other way hands
   * a two-day diver the single-day figure.
   */
  describe("when the desk writes a status word after the boat ran", () => {
    async function staffer(ctx: Awaited<ReturnType<typeof twoDays>>) {
      const [member] = await listStaff(ctx.db, ctx.shop.id);
      if (!member) throw new Error("the seeded shop has to have staff to call the roll");
      return member.person.id;
    }

    async function callRoll(
      ctx: Awaited<ReturnType<typeof twoDays>>,
      status: "boarded" | "not_boarded" | "cleared",
      checkpoint: "departure" | "after_dive_1" = "after_dive_1",
      minutesAfterStart = 90,
      retractsEventId?: string,
    ) {
      // After a numbered dive a boarding is a pure headcount and is never
      // refused on readiness, so the seat needs no waiver for this fixture.
      const outcome = await recordRollCall(ctx.db, {
        shopId: ctx.shop.id,
        tripId: ctx.before.id,
        bookingId: ctx.earlierBooking.bookingId,
        recordedByPersonId: await staffer(ctx),
        status,
        checkpoint,
        occurredAt: new Date(ctx.before.startsAt.getTime() + minutesAfterStart * MINUTE_MS),
        retractsEventId,
      });
      return outcome.ok ? outcome.eventId : expect.fail(`${status} refused: ${outcome.reason}`);
    }

    const cancelSeat = (ctx: Awaited<ReturnType<typeof twoDays>>) =>
      ctx.db
        .update(bookings)
        .set({ status: "cancelled" })
        .where(eq(bookings.id, ctx.earlierBooking.bookingId));
    const cancelDeparture = (ctx: Awaited<ReturnType<typeof twoDays>>) =>
      ctx.db
        .update(tripsWithDeleted)
        .set(calledOffColumns())
        .where(eq(tripsWithDeleted.id, ctx.before.id));

    it("counts a seat cancelled after a standing boarding", async () => {
      const ctx = await twoDays(24, { logDive: false });
      await callRoll(ctx, "boarded");
      await cancelSeat(ctx);
      expect([...(await ctx.ask())]).toEqual([ctx.personId]);
    });

    it("reports a flagged departure the roll call vouches for, past a cancelled seat", async () => {
      const ctx = await twoDays(6, { logDive: false });
      await ctx.db
        .update(tripsWithDeleted)
        .set({ exceedsNoDecoLimits: true })
        .where(eq(tripsWithDeleted.id, ctx.before.id));
      await callRoll(ctx, "boarded");
      await cancelSeat(ctx);
      const days = await diveDaysBefore(
        ctx.db,
        ctx.shop.id,
        [ctx.personId],
        ctx.after.startsAt,
        ctx.shop.timezone,
      );
      expect([...days.decompression]).toEqual([ctx.personId]);
    });

    it("counts a departure marked cancelled after it ran with a roll call on it", async () => {
      // No dive logged: the roll call alone is what says the boat went.
      const ctx = await twoDays(24, { logDive: false });
      await callRoll(ctx, "boarded");
      await cancelDeparture(ctx);
      expect([...(await ctx.ask())]).toEqual([ctx.personId]);
    });

    it("counts a diver recorded not back aboard after the dive", async () => {
      // An after-dive `not_boarded` is the missing-diver row: they sailed.
      const ctx = await twoDays(24, { logDive: false });
      await callRoll(ctx, "not_boarded");
      await cancelSeat(ctx);
      expect((await ctx.ask()).size).toBe(1);
    });

    it("counts a staffer's seat on a departure they also crewed", async () => {
      // The other half of the head count: their result lives on the crew trail.
      const ctx = await twoDays(24, { logDive: false });
      await insertRoles(ctx.db, ctx.personId, "divemaster");
      await insertTripAssignment(ctx.db, {
        shopId: ctx.shop.id,
        tripId: ctx.before.id,
        personId: ctx.personId,
      });
      const outcome = await recordCrewRollCall(ctx.db, {
        shopId: ctx.shop.id,
        tripId: ctx.before.id,
        personId: ctx.personId,
        recordedByPersonId: await staffer(ctx),
        status: "boarded",
        checkpoint: "departure",
        occurredAt: new Date(ctx.before.startsAt.getTime() + 5 * MINUTE_MS),
      });
      expect(outcome).toMatchObject({ ok: true });
      await cancelSeat(ctx);
      expect((await ctx.ask()).size).toBe(1);
    });

    it("still excludes a cancelled seat nobody called on the roll", async () => {
      // The negative the change could quietly lose: without it, a rule written
      // only to the cases above could credit every cancellation.
      const ctx = await twoDays(24);
      await cancelSeat(ctx);
      expect((await ctx.ask()).size).toBe(0);
    });

    it("does not count a dock not-boarded, which means never left", async () => {
      const ctx = await twoDays(24, { logDive: false });
      await callRoll(ctx, "not_boarded", "departure", 5);
      await cancelSeat(ctx);
      expect((await ctx.ask()).size).toBe(0);
    });

    it("does not count a boarding the rail retracted", async () => {
      // An undo naming the boarding drops the checkpoint out, never back to that boarding.
      const ctx = await twoDays(24, { logDive: false });
      await callRoll(ctx, "cleared", "after_dive_1", 95, await callRoll(ctx, "boarded"));
      await cancelDeparture(ctx);
      expect((await ctx.ask()).size).toBe(0);
    });

    it("leaves a no-show excluded, whatever the roll call says", async () => {
      // A boarding reclaims a no-show seat to `booked`, so a
      // standing `no_show` is always the newer human statement.
      const ctx = await twoDays(24, { logDive: false });
      await callRoll(ctx, "boarded");
      await ctx.db
        .update(bookings)
        .set({ status: "no_show" })
        .where(eq(bookings.id, ctx.earlierBooking.bookingId));
      expect((await ctx.ask()).size).toBe(0);
    });
  });

  it("answers an empty roster with an empty set", async () => {
    const { db, shop, after } = await twoDays();
    expect(await peopleWhoDivedBefore(db, shop.id, [], after.startsAt, shop.timezone)).toEqual(
      new Set(),
    );
  });
});
