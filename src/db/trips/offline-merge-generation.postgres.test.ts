import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { getTripManifest, recordRollCall } from "@/db/boarding/manifests";
import type { AppDb } from "@/db/client";
import { getDiverMergePreview, mergeDiverRecords } from "@/db/people/diver-merge";
import { bookings, peopleWithRemoved, personRoles, rollCallEventsBothSubjects } from "@/db/schema";
import { seedDemo } from "@/db/seed";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { buildOfflineManifestCopies } from "@/features/boarding/offline-manifest-snapshots";
import { nowDate } from "@/lib/time/clock";
import { describePostgres, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { listStaff, moveTrip } from "./trips";
import { upcomingTripsWithCounts } from "./trips-queries.test-support";

vi.mock("next/headers", async () => (await import("@/test/next-headers")).nextHeadersStub());
beforeAll(() => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1"));
afterAll(() => vi.unstubAllEnvs());

describePostgres("offline evidence across diver merge", () => {
  for (const order of ["merge first", "intake first"] as const) {
    it(`keeps the old mark out of the survivor's manifest when ${order}`, async () => {
      const pg = await postgresTestDb();
      await seedDemo(pg.db, "lean");
      const shop = await getShopBySlug(pg.db, "blue-mantis");
      if (!shop) throw new Error("shop missing");
      const trip = (await upcomingTripsWithCounts(pg.db, shop.id, new Date(0))).find((row) =>
        row.title.startsWith("Two-Tank Reef — Molasses"),
      );
      const owner = (await listStaff(pg.db, shop.id)).find((staff) =>
        staff.roles.includes("owner"),
      );
      if (!trip || !owner) throw new Error("fixture missing");
      expect(
        await moveTrip(pg.db, shop.id, trip.id, new Date(nowDate().getTime() + 7 * 86400000)),
      ).toMatchObject({ ok: true });
      const [source, survivor] = await pg.db
        .insert(peopleWithRemoved)
        .values([
          { shopId: shop.id, fullName: "Maya Rivera" },
          { shopId: shop.id, fullName: "Maya Rivera" },
        ])
        .returning();
      if (!source || !survivor) throw new Error("people missing");
      await pg.db.insert(personRoles).values([
        { personId: source.id, role: "diver" },
        { personId: survivor.id, role: "diver" },
      ]);
      const [booking] = await pg.db
        .insert(bookings)
        .values({
          shopId: shop.id,
          tripId: trip.id,
          personId: source.id,
          bookedAs: "diver",
          status: "booked",
        })
        .returning();
      if (!booking) throw new Error("booking missing");
      const saved = (await buildOfflineManifestCopies(pg.db, shop, owner.person.id, [trip.id]))
        .payloads[0];
      const witness = saved?.rollCallWitnesses?.[`seat:${booking.id}:after_dive_1`];
      if (!saved?.snapshotId || !witness) throw new Error("witness missing");
      const id = crypto.randomUUID();
      const input = {
        shopId: shop.id,
        tripId: trip.id,
        bookingId: booking.id,
        recordedByPersonId: owner.person.id,
        checkpoint: "after_dive_1" as const,
        status: "not_boarded" as const,
        source: "offline" as const,
        clientEventId: id,
        observedEvidenceIds: [],
        meetingDay: saved.rollCallMeetingDay ?? 0,
        offlineSnapshotId: saved.snapshotId,
        offlineErasureEpochToken: saved.erasureEpochToken,
        rollCallWitness: witness,
        offlineSnapshotSavedAt: nowDate(),
      };
      const preview = await getDiverMergePreview(pg.db, shop.id, source.id, survivor.id);
      expect(preview?.refusal).toBeNull();
      const mergeInput = {
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: owner.person.id,
        acknowledged: preview?.acknowledgement || undefined,
      };
      let entered!: () => void;
      let release!: () => void;
      const holding = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const first = pg.connect().transaction(async (tx) => {
        const result =
          order === "merge first"
            ? await mergeDiverRecords({ ...mergeInput, db: tx })
            : await recordRollCall(tx as unknown as AppDb, input);
        entered();
        await gate;
        return result;
      });
      await Promise.race([
        holding,
        first.then(() => {
          throw new Error("first transaction ended early");
        }),
      ]);
      const second =
        order === "merge first"
          ? recordRollCall(pg.connect(), input)
          : mergeDiverRecords({ ...mergeInput, db: pg.connect() });
      try {
        await waitForLockWaiters(pg.db, 1);
      } finally {
        release();
      }
      expect(await first).toMatchObject({ ok: true });
      expect(await second).toMatchObject(
        order === "merge first" ? { ok: false, reason: "review_required" } : { ok: true },
      );
      const [seat] = await pg.db.select().from(bookings).where(eq(bookings.id, booking.id));
      expect(seat?.personId).toBe(survivor.id);
      expect(seat?.offlineAssignmentGeneration).not.toBe(0);
      const manifest = await getTripManifest(pg.db, shop.id, trip.id, "after_dive_1");
      expect(
        manifest?.divers.find((diver) => diver.bookingId === booking.id)?.rollCall?.state,
      ).not.toBe("not_boarded");
      expect(
        await pg.db
          .select()
          .from(rollCallEventsBothSubjects)
          .where(eq(rollCallEventsBothSubjects.clientEventId, id)),
      ).toHaveLength(order === "intake first" ? 1 : 0);
    });
  }
});
