import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { otherShop, refusedBy } from "@/test/other-shop";

const ctx = fileScopedShopContext();

describe("a trip's crew is the trip's own shop's staff", () => {
  it("refuses another shop's person on this shop's trip", async () => {
    const other = await otherShop(ctx.db);
    await refusedBy(
      ctx.db,
      "trip_assignments_person_id_fk",
      sql`insert into trip_assignments (shop_id, trip_id, person_id)
        select shop_id, id, ${other.person.id} from trips where shop_id = ${ctx.shop.id} limit 1`,
    );
  });

  it("refuses this shop's person on another shop's trip", async () => {
    const other = await otherShop(ctx.db);
    await refusedBy(
      ctx.db,
      "trip_assignments_trip_id_fk",
      sql`insert into trip_assignments (shop_id, trip_id, person_id)
        select shop_id, ${other.trip.id}, id from people where shop_id = ${ctx.shop.id} limit 1`,
    );
  });

  it("refuses a crew row that names no shop", async () => {
    await expect(
      ctx.db.execute(
        sql`insert into trip_assignments (trip_id, person_id)
          select trips.id, people.id from trips join people using (shop_id)
          where trips.shop_id = ${ctx.shop.id} limit 1`,
      ),
    ).rejects.toMatchObject({ cause: { code: "23502" } });
  });
});
