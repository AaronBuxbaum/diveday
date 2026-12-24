import { describe, expect, it } from "vitest";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { prepareContactImport } from "@/test/import-fixture";
import { commitContactImport } from "@/test/words-wiring";
import { accountPersonId } from "./store.test-support";

const OTHER = "people_shop_id_id_unique";

describe("commitContactImport and the indexes on people", () => {
  it("throws an index that is not the address's", async () => {
    const { db, shop } = await seededShopContext();
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const csv = "full_name,email\nRita Import,rita.index@example.com";
    const run = () =>
      commitContactImport(db, shop.id, prepareContactImport(csv), importer);
    await expect(whileViolating(db, "people", OTHER, run)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
  });
});
