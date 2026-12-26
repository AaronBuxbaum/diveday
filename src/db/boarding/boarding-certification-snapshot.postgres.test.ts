import { and, eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { cards, peopleWithRemoved, rollCallEventsBothSubjects } from "@/db/schema";
import { seedDemo } from "@/db/seed";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { anonymizeDiver } from "@/features/records/anonymize";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { advanceClock } from "@/test/clock";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { insertCard, insertPerson, insertRoles } from "@/test/rows";
import { lockBoardingCertificationEvidence } from "./boarding-certification-snapshot";
import { recordRollCall } from "./manifests";

describePostgres("boarding certification capture and concurrent erasure", () => {
  it("refuses a transaction whose snapshot can predate the evidence lock", async () => {
    const pg = await postgresTestDb();
    await expect(
      pg.connect().transaction(async (tx) => {
        await tx.execute(sql`set transaction isolation level repeatable read`);
        await lockBoardingCertificationEvidence(
          tx,
          "11111111-1111-4111-8111-111111111111",
          "boarding",
        );
      }),
    ).rejects.toThrow(/READ COMMITTED/);
  });
  it("allows two boardings together while a person rewrite waits for both", async () => {
    const pg = await postgresTestDb();
    const shopId = "11111111-1111-4111-8111-111111111111";
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const holding: string[] = [];
    const start = (mode: "boarding" | "rewrite", lockShopId = shopId) => {
      let acquired!: () => void;
      const locked = new Promise<void>((resolve) => {
        acquired = resolve;
      });
      const transaction = pg.connect().transaction(async (tx) => {
        await lockBoardingCertificationEvidence(tx, lockShopId, mode);
        holding.push(`${mode} ${lockShopId}`);
        acquired();
        await hold;
      });
      return { locked, transaction };
    };
    const first = start("boarding");
    const second = start("boarding");
    try {
      await Promise.race([first.locked, first.transaction]);
      await Promise.race([second.locked, second.transaction]);
      const otherShopId = "22222222-2222-4222-8222-222222222222";
      const otherShop = start("rewrite", otherShopId);
      await Promise.race([otherShop.locked, otherShop.transaction]);
      const rewrite = start("rewrite");
      try {
        await waitForLockWaiters(pg.db, 1);
        expect(holding).toEqual([
          `boarding ${shopId}`,
          `boarding ${shopId}`,
          `rewrite ${otherShopId}`,
        ]);
      } finally {
        release();
        await Promise.all([
          first.transaction,
          second.transaction,
          otherShop.transaction,
          rewrite.transaction,
        ]);
      }
    } finally {
      release();
      await Promise.allSettled([first.transaction, second.transaction]);
    }
  });
  it("keeps cards and reviewer from one statement snapshot across a concurrent change", async () => {
    const pg = await postgresTestDb();
    await seedDemo(pg.db, "history");
    const shop = await getShopBySlug(pg.db, "blue-mantis");
    if (!shop) throw new Error("shop missing");
    const reef = (await upcomingTripsWithCounts(pg.db, shop.id, new Date(0))).find((trip) =>
      trip.title.startsWith("Two-Tank Reef — Molasses"),
    );
    if (!reef) throw new Error("trip missing");
    const [seat] = await getTripRoster(pg.db, shop.id, reef.id);
    const [staff] = await listStaff(pg.db, shop.id);
    if (!seat || !staff) throw new Error("seat or staff missing");
    const reviewer = await insertPerson(pg.db, shop.id, { fullName: "Original name" });
    const card = await insertCard(
      pg.db,
      { shopId: shop.id, personId: seat.person.id },
      {
        kind: "level",
        agency: "padi",
        level: "rescue",
        identifier: "STATEMENT-CARD",
        status: "verified",
        reviewedAt: nowDate(),
        reviewedByPersonId: reviewer.id,
      },
    );
    const issued = await issueWaiverRequest(pg.db, { shopId: shop.id, bookingId: seat.booking.id });
    if (!issued.ok) throw new Error("waiver missing");
    await completeWaiver(pg.db, issued.key, {
      signerName: seat.person.fullName,
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    await pg.db.execute(
      sql`create function gate_certificate_capture() returns trigger language plpgsql as $$ begin perform pg_advisory_xact_lock(73033); return new; end $$`,
    );
    await pg.db.execute(
      sql`create trigger gate_certificate_capture before insert on roll_call_events for each row execute function gate_certificate_capture()`,
    );
    const gate = await holdRowLock(pg, sql`select pg_advisory_xact_lock(73033)`);
    const boarding = recordRollCall(pg.connect(), {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: seat.booking.id,
      recordedByPersonId: staff.person.id,
      status: "boarded",
    });
    try {
      await waitForLockWaiters(pg.db, 1);
      advanceClock(60_000);
      await pg.db
        .update(cards)
        .set({ status: "pending", reviewedAt: null, reviewedByPersonId: null })
        .where(and(eq(cards.id, card.id), eq(cards.kind, "level")));
      await pg.db
        .update(peopleWithRemoved)
        .set({ fullName: "Updated name" })
        .where(eq(peopleWithRemoved.id, reviewer.id));
    } finally {
      await gate.release();
    }
    const result = await boarding;
    if (!result.ok) throw new Error("boarding refused");
    const [event] = await pg.db
      .select()
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.id, result.eventId));
    expect(
      event?.certificationSnapshot?.find((row) => row.identifier === "STATEMENT-CARD"),
    ).toMatchObject({ status: "verified", reviewedByName: "Original name" });
    expect(event?.certificationSnapshotStartedAt?.getTime()).toBeLessThan(
      event?.certificationSnapshotCapturedAt?.getTime() ?? 0,
    );
  });
  it("records a later capture time when a card is reviewed while boarding waits", async () => {
    const pg = await postgresTestDb();
    await seedDemo(pg.db, "history");
    const shop = await getShopBySlug(pg.db, "blue-mantis");
    if (!shop) throw new Error("shop missing");
    const reef = (await upcomingTripsWithCounts(pg.db, shop.id, new Date(0))).find((trip) =>
      trip.title.startsWith("Two-Tank Reef — Molasses"),
    );
    if (!reef) throw new Error("trip missing");
    const [seat] = await getTripRoster(pg.db, shop.id, reef.id);
    const [staff] = await listStaff(pg.db, shop.id);
    if (!seat || !staff) throw new Error("seat or staff missing");
    const card = await insertCard(
      pg.db,
      { shopId: shop.id, personId: seat.person.id },
      {
        kind: "level",
        agency: "padi",
        level: "rescue",
        identifier: "REVIEW-WHILE-WAITING",
        status: "pending",
      },
    );
    const issued = await issueWaiverRequest(pg.db, { shopId: shop.id, bookingId: seat.booking.id });
    if (!issued.ok) throw new Error("waiver missing");
    await completeWaiver(pg.db, issued.key, {
      signerName: seat.person.fullName,
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    const gate = await holdRowLock(
      pg,
      sql`select id from bookings where id = ${seat.booking.id} for update`,
    );
    const tap = nowDate();
    const boarding = recordRollCall(pg.connect(), {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: seat.booking.id,
      recordedByPersonId: staff.person.id,
      status: "boarded",
    });
    try {
      await waitForLockWaiters(pg.db, 1);
      advanceClock(60_000);
      await pg.db
        .update(cards)
        .set({ status: "verified", reviewedAt: nowDate(), reviewedByPersonId: staff.person.id })
        .where(and(eq(cards.id, card.id), eq(cards.kind, "level")));
    } finally {
      await gate.release();
    }
    const result = await boarding;
    if (!result.ok) throw new Error("boarding refused");
    const [event] = await pg.db
      .select()
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.id, result.eventId));
    expect(event?.occurredAt).toEqual(tap);
    expect(event?.certificationSnapshotCapturedAt?.getTime()).toBeGreaterThan(tap.getTime());
    expect(
      event?.certificationSnapshot?.find((row) => row.identifier === "REVIEW-WHILE-WAITING"),
    ).toMatchObject({ status: "verified" });
  });
  it("erases reviewer names after concurrent merge and boarding", async () => {
    const pg = await postgresTestDb();
    await seedDemo(pg.db, "history");
    const shop = await getShopBySlug(pg.db, "blue-mantis");
    if (!shop) throw new Error("shop missing");
    const reef = (await upcomingTripsWithCounts(pg.db, shop.id, new Date(0))).find((trip) =>
      trip.title.startsWith("Two-Tank Reef — Molasses"),
    );
    if (!reef) throw new Error("trip missing");
    const [seat] = await getTripRoster(pg.db, shop.id, reef.id);
    const owner = (await listStaff(pg.db, shop.id)).find((row) => row.roles.includes("owner"));
    if (!seat || !owner) throw new Error("seat or owner missing");
    const source = await insertPerson(pg.db, shop.id, {
      fullName: "Former reviewer",
      dateOfBirth: "1980-04-02",
      roles: [],
    });
    const survivor = await insertPerson(pg.db, shop.id, {
      fullName: "Former reviewer",
      dateOfBirth: "1980-04-02",
      roles: [],
    });
    await insertRoles(pg.db, source.id, "diver");
    await insertRoles(pg.db, survivor.id, "diver");
    await insertCard(
      pg.db,
      { shopId: shop.id, personId: seat.person.id },
      {
        kind: "level",
        agency: "padi",
        level: "rescue",
        identifier: "MERGED-RACE-CARD",
        status: "verified",
        reviewedAt: nowDate(),
        reviewedByPersonId: source.id,
      },
    );
    const issued = await issueWaiverRequest(pg.db, { shopId: shop.id, bookingId: seat.booking.id });
    if (!issued.ok) throw new Error("waiver missing");
    await completeWaiver(pg.db, issued.key, {
      signerName: seat.person.fullName,
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    // Hold the shop evidence lock exclusively so both transactions reach the
    // same gate, regardless of which one the scheduler starts first.
    const gate = await holdRowLock(
      pg,
      sql`select pg_advisory_xact_lock(hashtext('boarding_certification_evidence'), hashtext(${shop.id}))`,
    );
    const merge = mergeDiverRecords({
      db: pg.connect(),
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.person.id,
    });
    const board = recordRollCall(pg.connect(), {
      shopId: shop.id,
      tripId: reef.id,
      bookingId: seat.booking.id,
      recordedByPersonId: owner.person.id,
      status: "boarded",
    });
    try {
      await waitForLockWaiters(pg.db, 2);
    } finally {
      await gate.release();
    }
    const [merged, boarded] = await Promise.all([merge, board]);
    expect(merged).toMatchObject({ ok: true });
    if (!boarded.ok) throw new Error("boarding refused");
    expect(
      await anonymizeDiver(pg.db, {
        shopId: shop.id,
        personId: survivor.id,
        actorPersonId: owner.person.id,
      }),
    ).toMatchObject({ ok: true });
    const [event] = await pg.db
      .select()
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.id, boarded.eventId));
    expect(
      event?.certificationSnapshot?.find((card) => card.identifier === "MERGED-RACE-CARD"),
    ).toMatchObject({ reviewedByPersonId: null, reviewedByName: null });
  });
  /**
   * A diver who reviewed their own card, boarded and erased at once. Each
   * contender waits on the seat (held by a third connection) only after it
   * holds the shop evidence lock, so the contender started first is parked
   * before the second one starts: the order is the test's, not the scheduler's.
   */
  async function raceSelfReviewBoardingWithErasure(first: "boarding" | "erasure") {
    const pg = await postgresTestDb();
    await seedDemo(pg.db, "history");
    const shop = await getShopBySlug(pg.db, "blue-mantis");
    if (!shop) throw new Error("shop missing");
    const reef = (await upcomingTripsWithCounts(pg.db, shop.id, new Date(0))).find((trip) =>
      trip.title.startsWith("Two-Tank Reef — Molasses"),
    );
    if (!reef) throw new Error("trip missing");
    const [seat] = await getTripRoster(pg.db, shop.id, reef.id);
    const owner = (await listStaff(pg.db, shop.id)).find((row) => row.roles.includes("owner"));
    if (!seat || !owner) throw new Error("seat or owner missing");
    await insertCard(
      pg.db,
      { shopId: shop.id, personId: seat.person.id },
      {
        kind: "level",
        agency: "padi",
        level: "rescue",
        identifier: "SELF-REVIEW-CARD",
        status: "verified",
        reviewedAt: nowDate(),
        reviewedByPersonId: seat.person.id,
      },
    );
    const issued = await issueWaiverRequest(pg.db, { shopId: shop.id, bookingId: seat.booking.id });
    if (!issued.ok) throw new Error("waiver missing");
    await completeWaiver(pg.db, issued.key, {
      signerName: seat.person.fullName,
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    const seatEvents = () =>
      pg.db
        .select()
        .from(rollCallEventsBothSubjects)
        .where(eq(rollCallEventsBothSubjects.bookingId, seat.booking.id));
    const seeded = new Set((await seatEvents()).map((event) => event.id));
    const gate = await holdRowLock(
      pg,
      sql`select id from bookings where id = ${seat.booking.id} for update`,
    );
    const startBoarding = () =>
      recordRollCall(pg.connect(), {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: seat.booking.id,
        recordedByPersonId: owner.person.id,
        status: "boarded",
      });
    const startErasure = () =>
      anonymizeDiver(pg.connect(), {
        shopId: shop.id,
        personId: seat.person.id,
        actorPersonId: owner.person.id,
      });
    let board: ReturnType<typeof startBoarding> | undefined;
    let erase: ReturnType<typeof startErasure> | undefined;
    try {
      if (first === "boarding") board = startBoarding();
      else erase = startErasure();
      await waitForLockWaiters(pg.db, 1);
      if (first === "boarding") erase = startErasure();
      else board = startBoarding();
      await waitForLockWaiters(pg.db, 2);
    } finally {
      await gate.release();
    }
    const [boardResult, eraseResult] = await Promise.all([board, erase]);
    if (!boardResult || !eraseResult) throw new Error("contender missing");
    const events = (await seatEvents()).filter((event) => !seeded.has(event.id));
    return { boardResult, eraseResult, events, personId: seat.person.id };
  }

  it("redacts a self-reviewed boarding sighting that commits before erasure", async () => {
    const { boardResult, eraseResult, events, personId } =
      await raceSelfReviewBoardingWithErasure("boarding");
    expect(boardResult).toMatchObject({ ok: true });
    expect(eraseResult).toMatchObject({ ok: true });
    // ADR 20260802-diver-data-erasure: the sighting stands, the number
    // and the reviewer who is this diver do not.
    const card = events
      .flatMap((event) => event.certificationSnapshot ?? [])
      .find((row) => row.level === "rescue" && row.agency === "padi");
    expect(card).toMatchObject({
      status: "verified",
      identifier: null,
      reviewedByPersonId: null,
      reviewedByName: null,
    });
    expect(JSON.stringify(events)).not.toContain("SELF-REVIEW-CARD");
    expect(JSON.stringify(events.map((event) => event.certificationSnapshot))).not.toContain(
      personId,
    );
  });

  it("captures no evidence when boarding waits behind erasure", async () => {
    const { boardResult, eraseResult, events } = await raceSelfReviewBoardingWithErasure("erasure");
    expect(eraseResult).toMatchObject({ ok: true });
    if (!boardResult.ok) expect(["not_ready", "booking_unavailable"]).toContain(boardResult.reason);
    expect(events.every((event) => event.certificationSnapshot === null)).toBe(true);
  });
});
