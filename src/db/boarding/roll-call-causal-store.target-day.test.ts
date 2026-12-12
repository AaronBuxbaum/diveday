import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { tripScheduleDays } from "@/db/schema";
import { clientRollCallEvidenceId } from "@/lib/boarding/roll-call-causality";
import { nowMs } from "@/lib/time/clock";
import { manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { recordRollCall } from "./manifests";
import { causalRetractionTarget } from "./roll-call-causal-store";

it("lets a first-day undo name a first-day statement on a two-day trip", async () => {
  const { db, shop, reef, booking, staff } = await manifestContext();
  const baseTime = nowMs();
  await db.delete(tripScheduleDays).where(eq(tripScheduleDays.tripId, reef.id));
  await db.insert(tripScheduleDays).values(
    [0, 1].map((day) => ({
      tripId: reef.id,
      dayNumber: day + 1,
      startsAt: new Date(baseTime + day * 86_400_000 - 3_600_000),
      endsAt: new Date(baseTime + day * 86_400_000 + 3_600_000),
    })),
  );
  const subject = {
    shopId: shop.id,
    tripId: reef.id,
    checkpoint: "after_dive_1" as const,
    bookingId: booking.booking.id,
  };
  const targetId = crypto.randomUUID();
  const aboard = await recordRollCall(db, {
    ...subject,
    recordedByPersonId: staff.id,
    status: "boarded",
    clientEventId: targetId,
    observedEvidenceIds: [],
    meetingDay: 0,
  });
  expect(aboard).toMatchObject({ ok: true });

  const named = await causalRetractionTarget(db, subject, {
    retractsClientEventId: targetId,
    observedEvidenceIds: [clientRollCallEvidenceId(targetId)],
    meetingDay: 0,
  });
  expect(named).toEqual(expect.any(String));

  const fromTheSecondDay = await causalRetractionTarget(db, subject, {
    retractsClientEventId: targetId,
    observedEvidenceIds: [clientRollCallEvidenceId(targetId)],
    meetingDay: 1,
  });
  expect(fromTheSecondDay).toBeUndefined();
});
