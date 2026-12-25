import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { listShopIncidentReports } from "@/db/safety/incident-report-reads";
import { incidentReports, peopleWithRemoved, userAccounts } from "@/db/schema";
import { weeklyDigestSections } from "@/lib/reports/weekly-digest";
import { dbNow, fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { readWeeklyDigestFacts } from "./digest";

const ctx = fileScopedShopContext();

it("tells the owner on Monday about a real injury filed on a rehearsal departure", async () => {
  const { db, shop } = ctx;
  const monday = new Date(await dbNow(db));
  monday.setUTCHours(14, 0, 0, 0);
  do monday.setUTCDate(monday.getUTCDate() + 1);
  while (monday.getUTCDay() !== 1);
  const trainingDay = new Date(monday.getTime() - 3 * 24 * 60 * 60 * 1000);
  const [owner] = await db
    .select({ personId: peopleWithRemoved.id })
    .from(userAccounts)
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, userAccounts.personId))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(userAccounts.email, "dana@demo.invalid")));
  if (!owner) throw new Error("seeded owner missing");

  const facts = async () => (await readWeeklyDigestFacts(db, shop, monday)).grades.reports;
  const before = (await facts()).safety.incidents;

  const rehearsal = await insertTrip(db, shop.id, {
    startsAt: trainingDay,
    isRehearsal: true,
    isPrivate: true,
  });
  const deckhand = await insertPerson(db, shop.id, { fullName: "Tomas Reyes" });
  await insertBooking(db, { shopId: shop.id, tripId: rehearsal.id, personId: deckhand.id });
  const [report] = await db
    .insert(incidentReports)
    .values({
      shopId: shop.id,
      tripId: rehearsal.id,
      status: "filed",
      kind: "injury",
      severity: "serious",
      occurredAt: trainingDay,
      whatHappened: "Hand crushed between the hull and the dock during the drill",
      locationText: "Fuel dock",
      firstAidGiven: true,
      oxygenGiven: false,
      emergencyServicesCalled: true,
      handoverKind: "ems",
      handedOverAt: trainingDay,
      createdByPersonId: owner.personId,
      filedAt: trainingDay,
      filedByPersonId: owner.personId,
    })
    .returning({ id: incidentReports.id });

  // The Safety page lists it, so the email and the app now disagree.
  const safetyPage = await listShopIncidentReports(
    db,
    shop.id,
    owner.personId,
    new Date(trainingDay.getTime() - 1000),
    new Date(trainingDay.getTime() + 1000),
  );
  expect(safetyPage.map((line) => line.id)).toContain(report?.id);

  const after = await facts();
  expect(after.safety.incidents).toBe(before + 1);
  expect(weeklyDigestSections(after).some((section) => section.kind === "safety")).toBe(true);
});
