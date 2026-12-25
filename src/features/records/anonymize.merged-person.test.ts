import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { mergeDiverRecords } from "@/db/people/diver-merge";
import { peopleWithRemoved, personRoles } from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertPerson } from "@/test/rows";
import { anonymizeDiver } from "./anonymize";
import { mergedIntoChain } from "./anonymize/person";

const fileCtx = fileScopedShopContext({ history: true });

async function erasureFixtures() {
  const { db, shop } = fileCtx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  if (!owner) throw new Error("expected the seeded owner");
  return { db, shop, owner };
}

it("clears a directly erased person's staff portrait path", async () => {
  const { db, shop, owner } = await erasureFixtures();
  const person = await insertPerson(db, shop.id, {
    fullName: "Portrait subject",
    staffPhotoPath: "/demo-staff/dana-reyes.webp",
  });
  expect(
    (await anonymizeDiver(db, { shopId: shop.id, personId: person.id, actorPersonId: owner.id }))
      .ok,
  ).toBe(true);
  const [after] = await db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.id, person.id));
  expect(after.staffPhotoPath).toBeNull();
});

describe("anonymizeDiver — a merged-away record (issue #1014)", () => {
  /**
   * After a merge the source keeps every identifying column, and contact fields
   * only move onto the survivor where the survivor's own was null — so the
   * source's distinct email and phone live on that shell and nowhere else. The
   * shell is unreachable by hand (the diver page redirects a merged id to the
   * survivor before rendering, and that page holds the only erase form), so if
   * erasure does not follow the pointer nothing ever can.
   */
  it("refuses the shell itself and names the record it became", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const source = await insertPerson(db, shop.id, { fullName: "Adaeze Nwosu" });
    const survivor = await insertPerson(db, shop.id, { fullName: "Adaeze Nwosu" });
    const merged = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });
    expect(merged.ok).toBe(true);
    expect(
      await anonymizeDiver(db, { shopId: shop.id, personId: source.id, actorPersonId: owner.id }),
    ).toEqual({ ok: false, reason: "merged", survivorId: survivor.id });
  });

  it("ends its walk of merged records at one it has already met", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [first, second] = [await insertPerson(db, shop.id), await insertPerson(db, shop.id)];
    const mergeInto = (id: string, mergedIntoPersonId: string) =>
      db
        .update(peopleWithRemoved)
        .set({
          mergedIntoPersonId,
          mergedAt: nowDate(),
          mergedByPersonId: owner.id,
          deletedAt: nowDate(),
        })
        .where(eq(peopleWithRemoved.id, id));
    await mergeInto(first.id, second.id);
    await mergeInto(second.id, first.id);
    expect(await db.transaction((tx) => mergedIntoChain(tx, shop.id, first.id))).toEqual([
      second.id,
    ]);
  });

  it("erases the shell a merge left behind", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const source = await insertPerson(db, shop.id, {
      fullName: "Adaeze Nwosu",
      email: "adaeze@old.example",
      staffPhotoPath: "/demo-staff/dana-reyes.webp",
      phone: "+1 (305) 555-0142",
      dateOfBirth: "1990-04-02",
      emergencyContactName: "Ngozi Nwosu",
      emergencyContactPhone: "+1 (305) 555-0143",
    });
    const survivor = await insertPerson(db, shop.id, {
      fullName: "Adaeze Nwosu",
      email: "adaeze@new.example",
      dateOfBirth: "1990-04-02",
    });

    const merged = await mergeDiverRecords({
      db,
      shopId: shop.id,
      personId: source.id,
      survivorId: survivor.id,
      actorPersonId: owner.id,
    });
    expect(merged.ok).toBe(true);

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: survivor.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const rows = await db
      .select()
      .from(peopleWithRemoved)
      .where(inArray(peopleWithRemoved.id, [source.id, survivor.id]));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.fullName).not.toBe("Adaeze Nwosu");
      expect(row.staffPhotoPath).toBeNull();
      expect(row.email).toBeNull();
      expect(row.phone).toBeNull();
      expect(row.dateOfBirth).toBeNull();
      expect(row.emergencyContactName).toBeNull();
      expect(row.emergencyContactPhone).toBeNull();
      expect(row.anonymizedAt).not.toBeNull();
    }
    // The pointer and its stamps survive: what goes is the identity, not the row.
    const shell = rows.find((row) => row.id === source.id);
    expect(shell?.mergedIntoPersonId).toBe(survivor.id);
    expect(shell?.mergedAt).not.toBeNull();
  });
});
