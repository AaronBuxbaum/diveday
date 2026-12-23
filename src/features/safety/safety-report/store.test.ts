import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { activityEvents, tripAssignments, tripsWithDeleted } from "@/db/schema/index";
import { listStaff } from "@/db/trips/trips";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { shopMonthBounds } from "@/lib/time/zoned";
import { fileScopedShopContext } from "@/test/db";
import { summarizeSafetyYear } from "./rules";
import { getSafetyMonth, getSafetyYear } from "./store";

// The demo shop with its sailed history, one rolled-back transaction per test.
const ctx = fileScopedShopContext({ history: true });

const OTHER_SHOP = "99999999-8888-4777-8666-555555555555";
const FAR_PAST = new Date("2000-01-01T00:00:00Z");
const FAR_FUTURE = new Date("2100-01-01T00:00:00Z");

describe("getSafetyMonth", () => {
  it("accounts for every departure that came home, closed or not", async () => {
    const { db, shop } = ctx;
    const month = await getSafetyMonth(db, {
      shopId: shop.id,
      from: FAR_PAST,
      to: FAR_FUTURE,
      timeZone: shop.timezone,
    });
    expect(month.departuresBack).toBeGreaterThan(0);
    expect(month.rollCallsClosed + month.openRollCalls.length).toBe(month.departuresBack);
  });

  it("counts a card check written past, and only inside the period", async () => {
    const { db, shop } = ctx;
    const owner = (await listStaff(db, shop.id)).find((member) => member.roles.includes("owner"));
    if (!owner) throw new Error("expected an owner");
    const before = await getSafetyMonth(db, {
      shopId: shop.id,
      from: FAR_PAST,
      to: FAR_FUTURE,
      timeZone: shop.timezone,
    });
    const params = {
      actor: owner.person.fullName,
      diver: "A diver",
      from: "snorkeler",
      type: "diver",
      certCheck: "overridden",
      cleared: "",
    };
    await db.insert(activityEvents).values([
      {
        shopId: shop.id,
        actorPersonId: owner.person.id,
        code: "participant_type_changed",
        params,
        occurredAt: new Date("2026-06-15T12:00:00Z"),
      },
      {
        shopId: shop.id,
        actorPersonId: owner.person.id,
        code: "participant_type_changed",
        params: { ...params, certCheck: "cleared" },
        occurredAt: new Date("2026-06-15T12:00:00Z"),
      },
    ]);
    const after = await getSafetyMonth(db, {
      shopId: shop.id,
      from: FAR_PAST,
      to: FAR_FUTURE,
      timeZone: shop.timezone,
    });
    expect(after.certOverrides).toBe(before.certOverrides + 1);
    const july = await getSafetyMonth(db, {
      shopId: shop.id,
      from: new Date("2026-07-01T00:00:00Z"),
      to: new Date("2026-08-01T00:00:00Z"),
      timeZone: shop.timezone,
    });
    expect(july.certOverrides).toBe(0);
  });

  it("names a departure that came home with nobody on its crew (fourth review, item 13)", async () => {
    const { db, shop } = ctx;
    const before = await getSafetyMonth(db, {
      shopId: shop.id,
      from: FAR_PAST,
      to: FAR_FUTURE,
      timeZone: shop.timezone,
    });
    // The demo's sailed boats all carry crew now, so its record reads clean.
    expect(before.noCrewDepartures).toEqual([]);
    const [crewed] = await db
      .select({ tripId: tripAssignments.tripId })
      .from(tripAssignments)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripAssignments.tripId))
      .where(
        and(
          eq(tripsWithDeleted.shopId, shop.id),
          eq(
            tripsWithDeleted.description,
            "Sailed. Kept in the log for the shop's monthly numbers.",
          ),
        ),
      )
      .limit(1);
    if (!crewed) throw new Error("expected a crewed history boat");
    await db.delete(tripAssignments).where(eq(tripAssignments.tripId, crewed.tripId));
    const after = await getSafetyMonth(db, {
      shopId: shop.id,
      from: FAR_PAST,
      to: FAR_FUTURE,
      timeZone: shop.timezone,
    });
    expect(after.noCrewDepartures.map((row) => row.tripId)).toEqual([crewed.tripId]);
    // Review F1: "sailed" is a boat's word; the same day from the beach is not listed.
    await db
      .update(tripsWithDeleted)
      .set({ diveMode: "shore" })
      .where(eq(tripsWithDeleted.id, crewed.tripId));
    const ashore = await getSafetyMonth(db, {
      shopId: shop.id,
      from: FAR_PAST,
      to: FAR_FUTURE,
      timeZone: shop.timezone,
    });
    expect(ashore.noCrewDepartures).toEqual([]);
  });

  it("reads nothing of another shop's", async () => {
    const { db, shop } = ctx;
    const month = await getSafetyMonth(db, {
      shopId: OTHER_SHOP,
      from: FAR_PAST,
      to: FAR_FUTURE,
      timeZone: shop.timezone,
    });
    expect(month).toMatchObject({ departuresBack: 0, certOverrides: 0, crewSailings: 0 });
  });
});

describe("getSafetyYear", () => {
  it("is the sum of the twelve month pages it stands for", async () => {
    const { db, shop } = ctx;
    const now = nowDate();
    const thisYear = Number(calendarDateInTimezone(now, shop.timezone).slice(0, 4));
    let sailings = 0;
    for (const year of [thisYear - 1, thisYear]) {
      const months = [];
      for (let month = 1; month <= 12; month += 1) {
        const bounds = shopMonthBounds({ year, month }, shop.timezone);
        if (bounds.from >= now) break;
        months.push(
          await getSafetyMonth(db, { shopId: shop.id, ...bounds, timeZone: shop.timezone, now }),
        );
      }
      const whole = await getSafetyYear(db, shop.id, year, shop.timezone, now);
      expect(whole).toEqual(summarizeSafetyYear(months));
      sailings += whole.departuresBack;
    }
    expect(sailings).toBeGreaterThan(0);
    const theirs = await getSafetyYear(db, OTHER_SHOP, thisYear, shop.timezone, now);
    expect(theirs).toMatchObject({ departuresBack: 0, certOverrides: 0, crewSailings: 0 });
  });
});
