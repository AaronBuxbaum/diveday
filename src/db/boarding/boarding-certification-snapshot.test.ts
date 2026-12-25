import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { rollCallEventsBothSubjects } from "@/db/schema";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import { NOBODY, rollCallScenes } from "@/test/roll-call-scenes";
import {
  lockBoardingCertificationEvidence,
  rewriteBoardingSnapshotReviewer,
} from "./boarding-certification-snapshot";

const ctx = fileScopedShopContext();
const { boat, sceneOf, idOf } = rollCallScenes(ctx);

const cardOf = (reviewedByPersonId: string | null, reviewedByName: string | null) => ({
  kind: "level",
  agency: "padi",
  level: "rescue",
  specialty: null,
  identifier: "BOARD-CARD",
  status: "verified" as const,
  reviewedAt: "2026-07-01T00:00:00.000Z",
  reviewedByPersonId,
  reviewedByName,
  imported: false,
  selfDeclared: false,
});

async function boardedWith(cards: ReturnType<typeof cardOf>[]) {
  const id = idOf(await sceneOf(ctx.db, "diver").send());
  const event = eq(rollCallEventsBothSubjects.id, id);
  await ctx.db
    .update(rollCallEventsBothSubjects)
    .set({ certificationSnapshot: sql`${JSON.stringify(cards)}::jsonb` })
    .where(event);
  return async () => {
    const [row] = await ctx.db
      .select({ cards: rollCallEventsBothSubjects.certificationSnapshot })
      .from(rollCallEventsBothSubjects)
      .where(event);
    return row?.cards;
  };
}

it("repoints a merged reviewer and keeps the name they checked the card under", async () => {
  const theirs = cardOf(boat.crewId, "Sam As Written");
  const untouched = cardOf(NOBODY, "Somebody Else");
  const kept = await boardedWith([theirs, untouched]);
  await rewriteBoardingSnapshotReviewer(ctx.db, NOBODY, [boat.crewId], boat.ownerId);
  expect(await kept()).toEqual([theirs, untouched]);
  await rewriteBoardingSnapshotReviewer(ctx.db, boat.shopId, [boat.crewId], boat.ownerId);
  expect(await kept()).toEqual([cardOf(boat.ownerId, "Sam As Written"), untouched]);
});

it("takes an erased reviewer's name and id off the card, and nobody else's", async () => {
  const untouched = cardOf(NOBODY, "Somebody Else");
  const kept = await boardedWith([untouched, cardOf(boat.crewId, "Sam As Written")]);
  await rewriteBoardingSnapshotReviewer(ctx.db, boat.shopId, [boat.crewId], null);
  expect(await kept()).toEqual([untouched, cardOf(null, null)]);
});

it("bounds how long either side waits for the evidence lock", async () => {
  for (const mode of ["boarding", "rewrite"] as const) {
    await ctx.db.execute(sql`set local lock_timeout = '0'`);
    await lockBoardingCertificationEvidence(ctx.db, boat.shopId, mode);
    const { rows } = await ctx.db.execute<{ bound: string }>(
      sql`select current_setting('lock_timeout') as bound`,
    );
    expect(rows).toEqual([{ bound: "5s" }]);
  }
});

async function lockUnder(isolationLevel: "read committed" | "repeatable read") {
  const db = await unseededTestDb();
  return db.transaction((tx) => lockBoardingCertificationEvidence(tx, NOBODY, "boarding"), {
    isolationLevel,
  });
}

it("takes the boarding lock in a transaction that reads what is committed", async () => {
  await expect(lockUnder("read committed")).resolves.toBeUndefined();
});

it("refuses a transaction whose snapshot can predate the lock", async () => {
  await expect(lockUnder("repeatable read")).rejects.toThrow(/READ COMMITTED/);
});
