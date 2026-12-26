import { type SQL, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

async function reviewedCard(): Promise<{ id: string; reviewer: string }> {
  const result = await ctx.db.execute<{ id: string; reviewer: string }>(sql`
    select id, reviewed_by_person_id as reviewer from cards
    where shop_id = ${ctx.shop.id} and status = 'verified' and reviewed_at is not null
      and imported_at is null and issued_by_shop_at is null and deleted_at is null
    limit 1`);
  const row = result.rows[0];
  if (!row) throw new Error("the seed holds no reviewed card");
  return row;
}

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

describe("cards refuse a verdict with no evidence behind it", () => {
  it("refuses a verified card nobody reviewed, imported or issued", async () => {
    const card = await reviewedCard();
    await refusedBy(
      "cards_verified_has_evidence",
      sql`update cards set reviewed_at = null, reviewed_by_person_id = null where id = ${card.id}`,
    );
  });

  it("refuses a review with no reviewer, and a reviewer with no review", async () => {
    const card = await reviewedCard();
    await refusedBy(
      "cards_review_whole",
      sql`update cards set reviewed_by_person_id = null where id = ${card.id}`,
    );
    await refusedBy(
      "cards_review_whole",
      sql`update cards set status = 'pending', reviewed_at = null where id = ${card.id}`,
    );
  });

  it("refuses an agency verdict missing its time or the staffer who ran it", async () => {
    const card = await reviewedCard();
    await refusedBy(
      "cards_agency_verdict_whole",
      sql`update cards set agency_check_verdict = 'namesake' where id = ${card.id}`,
    );
    await refusedBy(
      "cards_agency_verdict_whole",
      sql`update cards set agency_check_verdict = 'namesake', agency_check_verdict_at = now() where id = ${card.id}`,
    );
  });

  it("refuses an archive with no kind, and a staffer's Delete with no staffer", async () => {
    const card = await reviewedCard();
    await refusedBy(
      "cards_deletion_whole",
      sql`update cards set deleted_at = now() where id = ${card.id}`,
    );
    await refusedBy(
      "cards_deletion_whole",
      sql`update cards set deleted_at = now(), deletion_kind = 'staff' where id = ${card.id}`,
    );
    await refusedBy(
      "cards_deletion_whole",
      sql`update cards set deleted_by_person_id = ${card.reviewer} where id = ${card.id}`,
    );
  });

  it("refuses a shop-issued card with no issuing staffer", async () => {
    const card = await reviewedCard();
    await refusedBy(
      "cards_issue_whole",
      sql`update cards set issued_by_shop_at = now() where id = ${card.id}`,
    );
  });

  it("still takes a system archive with nobody named, and an agency verdict whole", async () => {
    const card = await reviewedCard();
    await ctx.db.execute(
      sql`update cards set deleted_at = now(), deletion_kind = 'system',
        agency_check_verdict = 'namesake', agency_check_verdict_at = now(),
        agency_check_verdict_by_person_id = ${card.reviewer} where id = ${card.id}`,
    );

    const { rows } = await ctx.db.execute<{ deletion_kind: string; agency_check_verdict: string }>(
      sql`select deletion_kind, agency_check_verdict from cards where id = ${card.id}`,
    );
    expect(rows).toEqual([{ deletion_kind: "system", agency_check_verdict: "namesake" }]);
  });
});
