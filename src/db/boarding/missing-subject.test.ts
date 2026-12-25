import { expect, it } from "vitest";
import { crewSubject } from "@/db/boarding/roll-call-subject";
import { startMissingDiverReport } from "@/db/safety/missing-diver-report";
import { incidentReportPeople } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertTripAssignment } from "@/test/rows";
import { fixture } from "@/test/substrate-fixtures/db/incident-reports-test-fixtures";
import { affectedSubjects, rollCallHasThemBack } from "./missing-subject";

const ctx = fileScopedShopContext();

async function missingCrew() {
  const { db, shop } = ctx;
  const f = await fixture(db, shop.id);
  const trip = { shopId: shop.id, tripId: f.trip.id };
  await insertTripAssignment(db, { ...trip, personId: f.ashore.id });
  const mark = (status: "boarded" | "not_boarded") =>
    seedRollCallEvidence(
      db,
      {
        ...trip,
        ...crewSubject(f.ashore.id),
        recordedByPersonId: f.crew.id,
        status,
        checkpoint: "after_dive_1",
        occurredAt: nowDate(),
      },
      { observesPrevious: status === "boarded" },
    );
  await mark("not_boarded");
  const subject = { kind: "crew" as const, personId: f.ashore.id };
  const started = await startMissingDiverReport(db, {
    ...trip,
    subject,
    actorPersonId: f.crew.id,
  });
  if (!started.ok) throw new Error(`refused: ${started.reason}`);
  return { db, f, trip, subject, mark, reportId: started.reportId };
}

it("asks the roll call for a missing crew member, and never for an outsider or a witness", async () => {
  const { db, f, trip, subject, reportId } = await missingCrew();
  const named = { shopId: trip.shopId, reportId };
  await db.insert(incidentReportPeople).values([
    { ...named, outsiderName: "Somebody Else", involvement: "affected" as const },
    { ...named, personId: f.owner.id, involvement: "witness" as const },
  ]);
  expect(await affectedSubjects(db, trip.shopId, reportId)).toEqual([subject]);
});

it("has a crew member back only once the roll call says so", async () => {
  const { db, trip, subject, mark } = await missingCrew();
  const back = () => rollCallHasThemBack(db, { ...trip, subjects: [subject] });
  expect(await back()).toBe(false);
  await mark("boarded");
  expect(await back()).toBe(true);
  expect(await rollCallHasThemBack(db, { ...trip, subjects: [] })).toBe(false);
});
