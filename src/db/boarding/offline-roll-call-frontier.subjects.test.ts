import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { rollCallEventsBothSubjects, tripAssignments } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { clientRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { offlineFrontierMatches } from "./offline-roll-call-frontier";

const ctx = fileScopedShopContext();
const MINUTE_MS = 60_000;

async function reefWithCrew(db: AppDb, shopId: string) {
  const reef = (await upcomingTripsWithCounts(db, shopId, new Date(0))).find((trip) =>
    trip.title.startsWith("Two-Tank Reef — Molasses"),
  );
  const [seat] = reef ? await getTripRoster(db, shopId, reef.id) : [];
  const [staff] = await listStaff(db, shopId);
  if (!reef || !seat || !staff) throw new Error("demo reef trip, seat or staff missing");
  await db
    .insert(tripAssignments)
    .values({ shopId: shopId, tripId: reef.id, personId: staff.person.id })
    .onConflictDoNothing();
  return { tripId: reef.id, bookingId: seat.booking.id, staffId: staff.person.id };
}

describe.each(["seat", "crew"] as const)(
  "a %s's offline marks since the signed snapshot",
  (kind) => {
    async function chain() {
      const { db, shop } = ctx;
      const reef = await reefWithCrew(db, shop.id);
      const savedAt = new Date(nowMs() - 10 * MINUTE_MS);
      const snapshotId = crypto.randomUUID();
      const root = clientRollCallEvidenceId(crypto.randomUUID());
      const clientEventId = crypto.randomUUID();
      const [mark] = await seedRollCallEvidence(db, {
        shopId: shop.id,
        tripId: reef.tripId,
        recordedByPersonId: reef.staffId,
        subjectKind: kind,
        ...(kind === "seat" ? { bookingId: reef.bookingId } : { crewPersonId: reef.staffId }),
        status: "boarded",
        source: "offline",
        clientEventId,
        observedEvidenceIds: [root],
        offlineSnapshotSavedAt: kind === "seat" ? savedAt : null,
        occurredAt: new Date(savedAt.getTime() + MINUTE_MS),
      });
      if (!mark) throw new Error("offline mark missing");
      await db
        .update(rollCallEventsBothSubjects)
        .set({ captureContext: { offlineSnapshotId: snapshotId, offlineWitnessFrontier: [root] } })
        .where(eq(rollCallEventsBothSubjects.id, mark.id));
      const latest = clientRollCallEvidenceId(clientEventId);
      return {
        db,
        input: {
          shopId: shop.id,
          tripId: reef.tripId,
          checkpoint: "departure" as const,
          meetingDay: 0,
          subject: kind === "seat" ? { bookingId: reef.bookingId } : { personId: reef.staffId },
          snapshotId,
          captured: [root],
          current: [latest],
          observed: [latest],
        },
      };
    }

    it("reach the signed baseline through the subject's own chain", async () => {
      const { db, input } = await chain();
      expect(await offlineFrontierMatches(db, input)).toBe(true);
    });
  },
);
