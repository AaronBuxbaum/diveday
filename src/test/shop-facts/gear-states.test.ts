import { and, eq, inArray, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { gearItems, gearReservations } from "@/db/schema/index";
import { gearRegisterGroup } from "@/lib/gear/gear";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { applyFacts } from "./index";

const GEAR_ANSWER = z.object({
  gearUncollected: z.object({ labels: z.array(z.string()) }).optional(),
});

describe("the uncollected overdue gear fixture", () => {
  it("adds two overdue uncollected units only when requested, and is repeatable", async () => {
    const { db, shop } = await seededShopContext();
    const now = nowDate();
    const run = async (fact: string) =>
      GEAR_ANSWER.parse(await applyFacts([fact], { db, shop, actorId: "", now }));
    const calm = await run("gearOut");
    expect(calm.gearUncollected).toBeUndefined();
    const seeded = await run("gearUncollected");
    expect(seeded.gearUncollected?.labels).toEqual(["BCD #3", "BCD #4"]);
    expect((await run("gearUncollected")).gearUncollected).toEqual(seeded.gearUncollected);
    const rows = await db
      .select({ reservation: gearReservations })
      .from(gearReservations)
      .innerJoin(gearItems, eq(gearItems.id, gearReservations.gearItemId))
      .where(
        and(
          eq(gearReservations.shopId, shop.id),
          inArray(gearItems.label, ["BCD #3", "BCD #4"]),
          isNull(gearReservations.returnedAt),
          isNull(gearReservations.releasedAt),
        ),
      );
    expect(rows).toHaveLength(2);
    for (const { reservation } of rows) {
      expect(reservation.checkedOutAt).toBeNull();
      expect(reservation.personId).toBeTruthy();
      expect(gearRegisterGroup(reservation, calendarDateInTimezone(now, shop.timezone))).toBe(
        "overdue",
      );
    }
  });
});
