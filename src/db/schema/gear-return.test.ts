import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { refusedBy } from "@/test/other-shop";

const ctx = fileScopedShopContext({ history: true });

async function held(query: ReturnType<typeof sql>) {
  const rows = await ctx.db.execute<Record<string, unknown>>(query);
  expect(rows.rows.length).toBeGreaterThan(0);
}

describe("a gear reservation's return", () => {
  const aReservation = () =>
    sql`(select id from gear_reservations where shop_id = ${ctx.shop.id} limit 1)`;

  it("names how it came home only once it did", async () => {
    await held(sql`select 1 from gear_reservations where shop_id = ${ctx.shop.id}`);
    await refusedBy(
      ctx.db,
      "gear_reservations_outcome_on_return",
      sql`update gear_reservations set returned_at = null, return_outcome = 'all_good'
        where id = ${aReservation()}`,
    );
  });

  it("names who let it go only once it was let go", async () => {
    await refusedBy(
      ctx.db,
      "gear_reservations_released_by_on_release",
      sql`update gear_reservations set released_at = null,
          released_by_person_id = (select id from people where shop_id = ${ctx.shop.id} limit 1)
        where id = ${aReservation()}`,
    );
  });
});
