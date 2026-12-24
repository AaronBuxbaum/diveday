import { describe, expect, it } from "vitest";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { peopleWithRemoved } from "@/db/schema";
import { seededShopContext } from "@/test/db";
import { prepareContactImport } from "@/test/import-fixture";
import { thrownViolation, whileViolating, withRacingWriter } from "@/test/unique-violation";
import { commitContactImport } from "@/test/words-wiring";
import { accountPersonId } from "./store.test-support";

const OTHER = "people_shop_id_id_unique";
const CSV = "full_name,email\nRita Import,rita.index@example.com";

describe("commitContactImport and the indexes on people", () => {
  it("throws an index that is not the address's", async () => {
    const { db, shop } = await seededShopContext();
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const run = () => commitContactImport(db, shop.id, prepareContactImport(CSV), importer);
    await expect(whileViolating(db, "people", OTHER, run)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
  });

  it("updates the racing writer who took the row's address", async () => {
    const { db, shop } = await seededShopContext();
    const importer = await accountPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const racing = withRacingWriter(db, 1, async (tx) => {
      await tx
        .insert(peopleWithRemoved)
        .values({ shopId: shop.id, fullName: "Rita Import", email: "rita.index@example.com" });
    });
    expect(
      await commitContactImport(racing, shop.id, prepareContactImport(CSV), importer),
    ).toMatchObject({ peopleCreated: 0, peopleUpdated: 1 });
  });
});
