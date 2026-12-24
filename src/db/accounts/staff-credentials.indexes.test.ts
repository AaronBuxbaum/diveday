import { describe, expect, it } from "vitest";
import { listStaff } from "@/db/trips/trips";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { changeStaffCredential, createStaffCredential } from "./staff-credentials";

const LIVE = "staff_credentials_live_identity_unique";
const OTHER = "staff_credentials_shop_id_id_unique";

describe("staff credential writes and their indexes", () => {
  it("refuses a card already on file, and throws any other index", async () => {
    const { db, shop } = await seededShopContext();
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("seeded shop has no staff");
    const facts = {
      shopId: shop.id,
      personId: staff.person.id,
      kind: "instructor_rating" as const,
      name: "Instructor",
      identifier: "INDEX-1",
    };
    const create = () => createStaffCredential(db, facts);
    const row = await create();
    if (!row) throw new Error("credential did not insert");
    const change = () =>
      changeStaffCredential(db, {
        ...facts,
        credentialId: row.id,
        expectedRevision: row.revision,
        issuingBody: null,
        issuedAt: null,
        renewsAt: null,
        change: "corrected",
      });
    for (const write of [create, change]) {
      expect(await whileViolating(db, "staff_credentials", LIVE, write)).toBeNull();
      await expect(whileViolating(db, "staff_credentials", OTHER, write)).rejects.toMatchObject(
        thrownViolation(OTHER),
      );
    }
  });
});
