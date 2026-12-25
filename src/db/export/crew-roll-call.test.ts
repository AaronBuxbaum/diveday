// @vitest-environment node
import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { recordCrewRollCall } from "@/db/boarding/manifests";
import { rollCallEventsBothSubjects } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { ensureTripAssignment } from "@/test/rows";
import { manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";
import { loadShopExportBundleInput } from ".";

it("exports a crew mark with the marks it was made in sight of, and one made without any", async () => {
  const { db, shop, reef, staff } = await manifestContext();
  await ensureTripAssignment(db, { shopId: shop.id, tripId: reef.id, personId: staff.id });
  const mark = (
    checkpoint: "departure" | "after_dive_1",
    evidence: { observedEvidenceIds?: string[]; meetingDay?: number },
  ) =>
    recordCrewRollCall(db, {
      shopId: shop.id,
      tripId: reef.id,
      personId: staff.id,
      recordedByPersonId: staff.id,
      status: "boarded",
      checkpoint,
      clientEventId: crypto.randomUUID(),
      occurredAt: nowDate(),
      ...evidence,
    });
  expect(await mark("departure", { observedEvidenceIds: [], meetingDay: 0 })).toMatchObject({
    ok: true,
  });
  expect(await mark("after_dive_1", {})).toMatchObject({ ok: true });

  await db
    .update(rollCallEventsBothSubjects)
    .set({ captureContext: null })
    .where(
      and(
        eq(rollCallEventsBothSubjects.tripId, reef.id),
        eq(rollCallEventsBothSubjects.checkpoint, "after_dive_1"),
      ),
    );

  const input = await loadShopExportBundleInput(db, shop.id);
  const file = input?.tables.find((table) => table.file === "roll_call_crew_events.csv");
  if (!file) throw new Error("the export has no crew roll call");
  const cells = (checkpoint: string) => {
    const at = (header: string) => file.header.indexOf(header);
    const row = file.rows.find(
      (candidate) =>
        candidate[at("trip_id")] === reef.id &&
        candidate[at("person_id")] === staff.id &&
        candidate[at("checkpoint")] === checkpoint,
    );
    if (!row) throw new Error(`no crew mark exported at ${checkpoint}`);
    return (header: string) => row[at(header)];
  };
  const seen = cells("departure");
  expect(seen("status")).toBe("boarded");
  expect(seen("observed_evidence_ids")).toBe("[]");
  expect(seen("capture_context")).toContain('"meetingDay":0');
  expect(seen("person_name")).toBeTruthy();
  const unseen = cells("after_dive_1");
  expect(unseen("status")).toBe("boarded");
  expect(unseen("observed_evidence_ids")).toBeNull();
  expect(unseen("capture_context")).toBeNull();
});
