import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  incidentAlertRecipients,
  incidentReports,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { alertRecipientsOf } from "@/test/substrate-fixtures/db/alert-recipients-test-fixtures";
import {
  alarmReached,
  claimAlarmText,
  claimAllClearText,
  recordAlarmAttempt,
  recordAlarmOutcome,
  recordAllClearSent,
  textedAndNotCleared,
  toldAndNotCleared,
} from "./incident-alert-recipients";

const ctx = fileScopedShopContext();

async function setting() {
  const { db, shop } = ctx;
  const [owner, second] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .orderBy(peopleWithRemoved.id)
    .limit(2);
  const [trip] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.shopId, shop.id))
    .limit(1);
  if (!owner || !second || !trip) throw new Error("expected seeded rows");
  const reports = await db
    .insert(incidentReports)
    .values([0, 1].map(() => ({ shopId: shop.id, tripId: trip.id, createdByPersonId: owner.id })))
    .returning({ id: incidentReports.id, shopId: incidentReports.shopId });
  const [report, other] = reports;
  if (!report || !other) throw new Error("reports not written");
  return { db, report, other, owner: owner.id, second: second.id };
}

describe("one row per report and owner", () => {
  it("moves an owner from in flight to reached, on one row", async () => {
    const { db, report, other, owner } = await setting();
    await recordAlarmAttempt(db, report, owner);
    expect(await alarmReached(db, report)).toEqual([]);
    expect(await toldAndNotCleared(db, report)).toEqual([owner]);
    await recordAlarmOutcome(db, report, owner, true);
    expect(await alarmReached(db, report)).toEqual([owner]);
    expect((await alertRecipientsOf(db, report.id)).attempting).toEqual([]);
    expect(await db.select().from(incidentAlertRecipients)).toHaveLength(1);
    expect(await alarmReached(db, other)).toEqual([]);
    expect(await toldAndNotCleared(db, other)).toEqual([]);
  });

  it("owes nothing to an owner whose alarm failed", async () => {
    const { db, report, owner } = await setting();
    await recordAlarmAttempt(db, report, owner);
    await recordAlarmOutcome(db, report, owner, false);
    expect(await toldAndNotCleared(db, report)).toEqual([]);
    expect(await alarmReached(db, report)).toEqual([]);
  });

  it("owes nothing to an owner already cleared, and still counts them reached", async () => {
    const { db, report, owner, second } = await setting();
    await recordAlarmOutcome(db, report, owner, true);
    await recordAlarmOutcome(db, report, second, true);
    await recordAllClearSent(db, report, owner);
    expect(await toldAndNotCleared(db, report)).toEqual([second]);
    expect((await alarmReached(db, report)).sort()).toEqual([owner, second].sort());
  });
});

describe("a text claim is taken once", () => {
  it("refuses the second claim of the alarm, whatever else is on the row", async () => {
    const { db, report, other, owner } = await setting();
    await recordAlarmOutcome(db, report, owner, true);
    expect(await claimAlarmText(db, report, owner)).toBe(true);
    expect(await claimAlarmText(db, report, owner)).toBe(false);
    expect(await claimAlarmText(db, other, owner)).toBe(true);
    expect(await textedAndNotCleared(db, report)).toEqual([owner]);
  });

  it("gives the all-clear's text only to an owner texted the alarm, once", async () => {
    const { db, report, other, owner, second } = await setting();
    await recordAlarmOutcome(db, report, second, true);
    await claimAlarmText(db, report, owner);
    await claimAlarmText(db, other, owner);
    expect(await claimAllClearText(db, report, second)).toBe(false);
    expect(await claimAllClearText(db, report, owner)).toBe(true);
    expect(await claimAllClearText(db, report, owner)).toBe(false);
    expect(await textedAndNotCleared(db, report)).toEqual([]);
    expect(await textedAndNotCleared(db, other)).toEqual([owner]);
  });
});

describe("what the database refuses", () => {
  it("refuses an all-clear text on a row never texted the alarm", async () => {
    const { db, report, owner } = await setting();
    await expect(
      db.insert(incidentAlertRecipients).values({
        shopId: report.shopId,
        reportId: report.id,
        personId: owner,
        allClearTextClaimedAt: new Date("2026-10-01T15:20:00Z"),
      }),
    ).rejects.toMatchObject({
      cause: { constraint: "incident_alert_recipients_cleared_by_text_after_alarm" },
    });
  });

  it("refuses a person of another shop", async () => {
    const { db, report } = await setting();
    const [elsewhere] = await db
      .insert(shops)
      .values({ name: "Other", slug: "other-alarm-shop", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!elsewhere) throw new Error("shop not written");
    const [stranger] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: elsewhere.id, fullName: "Someone Else" })
      .returning({ id: peopleWithRemoved.id });
    if (!stranger) throw new Error("person not written");
    await expect(recordAlarmAttempt(db, report, stranger.id)).rejects.toMatchObject({
      cause: { constraint: "incident_alert_recipients_person_id_fk" },
    });
  });

  it("changes nothing on another shop's row, whichever shop is named", async () => {
    const { db, report, owner } = await setting();
    await claimAlarmText(db, report, owner);
    const [elsewhere] = await db
      .insert(shops)
      .values({ name: "Other", slug: "other-alarm-shop", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!elsewhere) throw new Error("shop not written");
    const before = await db.select().from(incidentAlertRecipients);
    const asElsewhere = { id: report.id, shopId: elsewhere.id };
    await recordAlarmOutcome(db, asElsewhere, owner, true);
    await recordAllClearSent(db, asElsewhere, owner);
    expect(await claimAllClearText(db, asElsewhere, owner)).toBe(false);
    expect(await textedAndNotCleared(db, asElsewhere)).toEqual([]);
    expect(await db.select().from(incidentAlertRecipients)).toEqual(before);
  });

  it("drops the rows with their report", async () => {
    const { db, report, owner } = await setting();
    await recordAlarmAttempt(db, report, owner);
    await db.delete(incidentReports).where(eq(incidentReports.id, report.id));
    expect(await db.select().from(incidentAlertRecipients)).toEqual([]);
  });
});
