import { expect, it } from "vitest";
import {
  incidentAlertRecipients,
  incidentReports,
  peopleWithRemoved,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { claimAlarmText, claimAllClearText, recordAlarmAttempt } from "./incident-alert-recipients";

/** Many passes claiming one owner's text at once, each on its own connection: PGlite has only one. */
describePostgres("a text claim under contention", () => {
  it("gives each text to exactly one of eight passes", async () => {
    const pg = await postgresTestDb();
    const { db } = pg;
    const [shop] = await db
      .insert(shops)
      .values({ name: "Claim Race", slug: "claim-race", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!shop) throw new Error("shop not written");
    const [owner] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Sal Rivera" })
      .returning({ id: peopleWithRemoved.id });
    const [trip] = await db
      .insert(tripsWithDeleted)
      .values({
        shopId: shop.id,
        title: "Reef",
        capacity: 12,
        startsAt: nowDate(),
        endsAt: new Date(nowDate().getTime() + 3_600_000),
      })
      .returning({ id: tripsWithDeleted.id });
    if (!owner || !trip) throw new Error("departure not written");
    const passes = Array.from({ length: 8 }, () => pg.connect());
    const winners = (claims: boolean[]) => claims.filter(Boolean).length;
    for (const rowExists of [false, true]) {
      const [report] = await db
        .insert(incidentReports)
        .values({ shopId: shop.id, tripId: trip.id, createdByPersonId: owner.id })
        .returning({ id: incidentReports.id, shopId: incidentReports.shopId });
      if (!report) throw new Error("report not written");
      if (rowExists) await recordAlarmAttempt(db, report, owner.id);
      const alarm = await Promise.all(passes.map((pass) => claimAlarmText(pass, report, owner.id)));
      expect(winners(alarm)).toBe(1);
      const clear = await Promise.all(
        passes.map((pass) => claimAllClearText(pass, report, owner.id)),
      );
      expect(winners(clear)).toBe(1);
    }
    expect(await db.select().from(incidentAlertRecipients)).toHaveLength(2);
  });
});
