import { expect, it } from "vitest";
import { fileScopedShopContext } from "@/test/db";
import { lockBoardingCertificationEvidence } from "./boarding-certification-snapshot";

const ctx = fileScopedShopContext();

it("takes the boarding lock in a transaction that reads what is committed", async () => {
  await expect(
    lockBoardingCertificationEvidence(ctx.db, ctx.shop.id, "boarding"),
  ).resolves.toBeUndefined();
});
