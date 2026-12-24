import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  incidentAlertRecipients,
  incidentReports,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { loadShopExportBundleInput } from ".";
import { table } from "./bundle-table.test-support";
import { INCIDENT_FILES } from "./shop-incident-files";

const ctx = fileScopedShopContext();

const at = (minute: number) => new Date(Date.UTC(2026, 9, 1, 15, minute));

it("lists who each report's alarm and all-clear reached, by when, and never another report's", async () => {
  const { db, shop } = ctx;
  const [first, second] = await db
    .select({ id: peopleWithRemoved.id, name: peopleWithRemoved.fullName })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .orderBy(peopleWithRemoved.id)
    .limit(2);
  const [trip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.shopId, shop.id))
    .limit(1);
  if (!first || !second || !trip) throw new Error("expected seeded rows");
  const [both, one, none] = await db
    .insert(incidentReports)
    .values(
      [0, 1, 2].map(() => ({ shopId: shop.id, tripId: trip.id, createdByPersonId: first.id })),
    )
    .returning({ id: incidentReports.id });
  if (!both || !one || !none) throw new Error("reports not written");
  await db.insert(incidentAlertRecipients).values([
    {
      shopId: shop.id,
      reportId: both.id,
      personId: first.id,
      alarmReachedAt: at(2),
      allClearSentAt: at(3),
    },
    {
      shopId: shop.id,
      reportId: both.id,
      personId: second.id,
      alarmReachedAt: at(1),
      allClearSentAt: at(4),
    },
    { shopId: shop.id, reportId: one.id, personId: second.id, alarmReachedAt: at(1) },
    {
      shopId: shop.id,
      reportId: none.id,
      personId: first.id,
      alarmAttemptingAt: at(1),
      alarmTextClaimedAt: at(1),
    },
  ]);

  const input = await loadShopExportBundleInput(db, shop.id);
  if (!input) throw new Error("shop failed to load");
  const csv = table(input, "incident_reports.csv");
  expect(csv.header).toEqual(INCIDENT_FILES[0]?.header);
  const told = (reportId: string) => {
    const row = csv.rows.find((cells) => cells[0] === reportId);
    return [
      "missing_alert_reached_person_ids",
      "missing_alert_reached_names",
      "missing_all_clear_sent_person_ids",
      "missing_all_clear_sent_names",
    ].map((column) => row?.[csv.header.indexOf(column)]);
  };
  expect(told(both.id)).toEqual([
    `${second.id}; ${first.id}`,
    `${second.name}; ${first.name}`,
    `${first.id}; ${second.id}`,
    `${first.name}; ${second.name}`,
  ]);
  expect(told(one.id)).toEqual([second.id, second.name, null, null]);
  expect(told(none.id)).toEqual([null, null, null, null]);
});
