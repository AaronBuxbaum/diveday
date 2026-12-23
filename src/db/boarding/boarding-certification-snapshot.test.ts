import { expect, it } from "vitest";
import { unseededTestDb } from "@/test/db";
import { lockBoardingCertificationEvidence } from "./boarding-certification-snapshot";

const SHOP_ID = "11111111-1111-4111-8111-111111111111";

async function lockUnder(isolationLevel: "read committed" | "repeatable read") {
  const db = await unseededTestDb();
  return db.transaction((tx) => lockBoardingCertificationEvidence(tx, SHOP_ID, "boarding"), {
    isolationLevel,
  });
}

it("takes the boarding lock in a transaction that reads what is committed", async () => {
  await expect(lockUnder("read committed")).resolves.toBeUndefined();
});

it("refuses a transaction whose snapshot can predate the lock", async () => {
  await expect(lockUnder("repeatable read")).rejects.toThrow(/READ COMMITTED/);
});
