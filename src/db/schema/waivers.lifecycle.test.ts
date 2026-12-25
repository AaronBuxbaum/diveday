import { type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext, seededShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

async function liveCompletedRelease() {
  const {
    rows: [row],
  } = await ctx.db.execute<{ id: string; booking_id: string }>(sql`
    select id, booking_id from waiver_records
    where shop_id = ${ctx.shop.id} and status = 'completed' and superseded_at is null
      and booking_id is not null
    limit 1`);
  if (!row) throw new Error("the seed holds no live completed release on a seat");
  return row;
}

async function refusedBy(constraint: string, query: SQL) {
  const failure = await ctx.db.execute(query).then(
    () => null,
    (error: { cause?: { constraint?: string; message?: string }; message?: string }) => error,
  );
  expect(failure?.cause?.constraint ?? failure?.cause?.message ?? failure?.message).toContain(
    constraint,
  );
}

describe("waiver_records refuses a release whose lifecycle contradicts itself", () => {
  it("refuses a completed release whose answers referred the diver to a physician", async () => {
    const release = await liveCompletedRelease();
    await refusedBy(
      "waiver_records_status_matches_referral",
      sql`update waiver_records set medical_review_required = true where id = ${release.id}`,
    );
  });

  it("refuses a release parked in medical review with no referral behind it", async () => {
    const release = await liveCompletedRelease();
    await refusedBy(
      "waiver_records_status_matches_referral",
      sql`update waiver_records set status = 'medical_review' where id = ${release.id}`,
    );
  });

  it("refuses a completed release with no signature time", async () => {
    const release = await liveCompletedRelease();
    await refusedBy(
      "waiver_records_diver_signature_whole",
      sql`update waiver_records set signed_at = null where id = ${release.id}`,
    );
  });

  it("refuses a completed release with no consent, method or completion stamp", async () => {
    const release = await liveCompletedRelease();
    for (const column of ["consented_at", "signature_method", "completed_at"]) {
      await ctx.db.execute(sql`savepoint before_blank`);
      await refusedBy(
        "waiver_records_diver_signature_whole",
        sql`update waiver_records set ${sql.identifier(column)} = null where id = ${release.id}`,
      );
      await ctx.db.execute(sql`rollback to savepoint before_blank`);
    }
  });

  it("refuses a pending request that carries a signature", async () => {
    const release = await liveCompletedRelease();
    await refusedBy(
      "waiver_records_diver_signature_whole",
      sql`update waiver_records set status = 'pending' where id = ${release.id}`,
    );
  });

  it("refuses an integrity hash without the version that reads it", async () => {
    const release = await liveCompletedRelease();
    await refusedBy(
      "waiver_records_integrity_pair",
      sql`update waiver_records set integrity_hash = 'abc', integrity_version = null where id = ${release.id}`,
    );
  });

  it("refuses a second live record on one seat", async () => {
    const release = await liveCompletedRelease();
    await refusedBy(
      "waiver_records_booking_live_unique",
      sql`insert into waiver_records (shop_id, booking_id, person_id, template_id, template_title, template_version, template_body)
        select shop_id, booking_id, person_id, template_id, template_title, template_version, template_body
        from waiver_records where id = ${release.id}`,
    );
  });

  it("still takes a superseded record beside the live one", async () => {
    const release = await liveCompletedRelease();
    await ctx.db.execute(
      sql`insert into waiver_records (shop_id, booking_id, person_id, template_id, template_title, template_version, template_body, superseded_at)
        select shop_id, booking_id, person_id, template_id, template_title, template_version, template_body, now()
        from waiver_records where id = ${release.id}`,
    );

    const { rows } = await ctx.db.execute<{ live: boolean }>(
      sql`select (superseded_at is null) as live from waiver_records
        where booking_id = (select booking_id from waiver_records where id = ${release.id})
        order by live`,
    );
    expect(rows).toEqual([{ live: false }, { live: true }]);
  });
});

describe("both seeds satisfy the waiver lifecycle", () => {
  it("loads the history seed", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const result = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from waiver_records where shop_id = ${shop.id}`,
    );
    expect(result.rows[0]?.n).toBeGreaterThan(0);
  });
});
