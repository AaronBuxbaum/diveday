import { sql } from "drizzle-orm";
import { describe, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { otherShop, refusedBy } from "@/test/other-shop";

const ctx = fileScopedShopContext();

const aSeat = () => sql`(select id from bookings where shop_id = ${ctx.shop.id} limit 1)`;

describe("a seat's own pointers", () => {
  it("refuses a party lead from another shop", async () => {
    const other = await otherShop(ctx.db);
    await refusedBy(
      ctx.db,
      "bookings_party_lead_booking_id_fk",
      sql`update bookings set party_lead_booking_id = ${other.booking.id} where id = ${aSeat()}`,
    );
  });

  it("refuses a seat that leads its own party", async () => {
    await refusedBy(
      ctx.db,
      "bookings_party_lead_not_self",
      sql`update bookings set party_lead_booking_id = id where id = ${aSeat()}`,
    );
  });
});
