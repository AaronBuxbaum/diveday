import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { peopleWithRemoved } from "@/db/schema";
import { listShopStaff, setStaffEmergencyContact } from "@/features/accounts/staff-accounts";
import type { Role } from "@/lib/accounts/authz";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertEach, insertPerson, insertRoles, insertShop, insertUserAccount } from "@/test/rows";

const ctx = fileScopedShopContext();

let seq = 0;

/** A staff person with a real account, for scenarios that need one already in place. */
async function makeStaff(
  db: AppDb,
  shopId: string,
  roles: Role[],
  opts: { status?: "invited" | "active" | "disabled" } = {},
): Promise<{ personId: string; userAccountId: string }> {
  seq += 1;
  const person = await insertPerson(db, shopId, {
    fullName: `Staff ${seq}`,
    email: `staff.${seq}@example.com`,
    roles: [],
  });
  if (roles.length > 0) {
    await insertEach(
      roles.map((role) => ({ personId: person.id, role })),
      (row) => insertRoles(db, row.personId, row.role),
    );
  }
  const account = await insertUserAccount(db, person.id, {
    email: `staff.${seq}@example.com`,
    status: opts.status ?? "active",
  });
  return { personId: person.id, userAccountId: account.id };
}

describe("setStaffEmergencyContact", () => {
  // Why this exists at all: the printed boat manifest carries every diver's
  // emergency contact and carried none for crew, so the paper a coastguard
  // reads answered "who do we call?" for the paying passengers and for neither
  // of the two staff most reliably in the water.
  it("stores both halves and reads them back through listShopStaff", async () => {
    const { db, shop } = ctx;
    const { personId } = await makeStaff(db, shop.id, ["captain"]);

    const result = await setStaffEmergencyContact(db, {
      shopId: shop.id,
      personId,
      name: "  Marta Okonkwo (sister)  ",
      phone: "  +1-305-555-0114  ",
    });

    expect(result).toEqual({ ok: true });
    const member = (await listShopStaff(db, shop.id)).find((s) => s.personId === personId);
    // Trimmed on the way in — a trailing space is invisible on screen and
    // makes an exact-match read of the stored value fail for no visible reason.
    expect(member).toMatchObject({
      emergencyContactName: "Marta Okonkwo (sister)",
      emergencyContactPhone: "+1-305-555-0114",
    });
  });

  it("clears both halves when both are emptied", async () => {
    const { db, shop } = ctx;
    const { personId } = await makeStaff(db, shop.id, ["captain"]);
    await setStaffEmergencyContact(db, {
      shopId: shop.id,
      personId,
      name: "Marta",
      phone: "+1-305-555-0114",
    });

    const cleared = await setStaffEmergencyContact(db, {
      shopId: shop.id,
      personId,
      name: "",
      phone: "",
    });

    expect(cleared).toEqual({ ok: true });
    const member = (await listShopStaff(db, shop.id)).find((s) => s.personId === personId);
    // Null, not "" — the manifest renders "Not on file" on absence, and an
    // empty string is a value that prints as a blank instead.
    expect(member).toMatchObject({
      emergencyContactName: null,
      emergencyContactPhone: null,
    });
  });

  it("refuses a name with no number, and a number with no name", async () => {
    // Half a contact is the shape that fails at the exact moment it is needed:
    // a name on the printed sheet with nothing to dial is worse than a blank,
    // because it reads as though somebody can be reached.
    const { db, shop } = ctx;
    const { personId } = await makeStaff(db, shop.id, ["captain"]);

    expect(
      await setStaffEmergencyContact(db, { shopId: shop.id, personId, name: "Marta", phone: " " }),
    ).toEqual({ ok: false, reason: "half_filled" });
    expect(
      await setStaffEmergencyContact(db, { shopId: shop.id, personId, name: "", phone: "+1-305" }),
    ).toEqual({ ok: false, reason: "half_filled" });

    const member = (await listShopStaff(db, shop.id)).find((s) => s.personId === personId);
    expect(member?.emergencyContactName).toBeNull();
  });

  it("refuses a person in another shop", async () => {
    // `people` is the only table here carrying a shop_id, and the action takes
    // a raw personId from a hidden form field — so this is the whole tenant
    // boundary for the write.
    const { db, shop } = ctx;
    seq += 1;
    const other = await insertShop(db, {
      name: "Other Shop",
      slug: `other-shop-${seq}`,
      timezone: "UTC",
    });
    const { personId } = await makeStaff(db, other.id, ["captain"]);

    const result = await setStaffEmergencyContact(db, {
      shopId: shop.id,
      personId,
      name: "Marta",
      phone: "+1-305-555-0114",
    });

    expect(result).toEqual({ ok: false, reason: "not_found" });
    const member = (await listShopStaff(db, other.id)).find((s) => s.personId === personId);
    expect(member?.emergencyContactName).toBeNull();
  });

  it("refuses a person in this shop who holds no staff role", async () => {
    // The team page's subjects are staff. Without this the action is a
    // general-purpose writer for any `people` row in the shop — every diver
    // record included — reachable by editing one hidden field.
    const { db, shop } = ctx;
    const diver = await insertPerson(db, shop.id, {
      fullName: "Ana Diaz",
      email: "ana.diaz@example.com",
    });

    const result = await setStaffEmergencyContact(db, {
      shopId: shop.id,
      personId: diver.id,
      name: "Marta",
      phone: "+1-305-555-0114",
    });

    expect(result).toEqual({ ok: false, reason: "not_found" });
    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, diver.id));
    expect(row?.emergencyContactName).toBeNull();
  });

  it("refuses a deleted person", async () => {
    const { db, shop } = ctx;
    const { personId } = await makeStaff(db, shop.id, ["captain"]);
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, personId));

    expect(
      await setStaffEmergencyContact(db, {
        shopId: shop.id,
        personId,
        name: "Marta",
        phone: "+1-305-555-0114",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});
