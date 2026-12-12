import { type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

async function refusedBy(constraint: string, query: SQL) {
  await ctx.db.execute(sql`savepoint before_refusal`);
  const failure = await ctx.db.execute(query).then(
    () => null,
    (error: { cause?: { constraint?: string; message?: string }; message?: string }) => error,
  );
  await ctx.db.execute(sql`rollback to savepoint before_refusal`);
  expect(failure?.cause?.constraint ?? failure?.cause?.message ?? failure?.message).toContain(
    constraint,
  );
}

describe("a roll call names a checkpoint the boat can hold", () => {
  it("refuses an after-dive checkpoint that is not dive one to five", async () => {
    for (const checkpoint of [
      "after_dive_1.5",
      "after_dive_-1",
      "after_dive_NaN",
      "after_dive_6",
    ]) {
      await refusedBy(
        "roll_call_events_checkpoint_known",
        sql`update roll_call_events set checkpoint = ${checkpoint}
          where id = (select id from roll_call_events where shop_id = ${ctx.shop.id} limit 1)`,
      );
      await refusedBy(
        "roll_call_deck_counts_checkpoint_known",
        sql`insert into roll_call_deck_counts (shop_id, trip_id, checkpoint, counted, recorded_by_person_id)
          select shop_id, trip_id, ${checkpoint}, 1, recorded_by_person_id from roll_call_events
          where shop_id = ${ctx.shop.id} limit 1`,
      );
    }
  });
});
