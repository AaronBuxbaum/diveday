import { and, eq, isNotNull, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { peopleWithRemoved, personRoles, waiverRecords } from "@/db/schema";
import { getSignedWaiverPage } from "@/features/waivers/signed-waiver-page";
import { getSignedRecordsPage, getWaiversPage } from "@/features/waivers/waivers-page";
import { fileScopedShopContext } from "@/test/db";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

async function setup() {
  const { db, shop } = ctx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  const [record] = await db
    .select({ id: waiverRecords.id, personId: waiverRecords.personId })
    .from(waiverRecords)
    .where(and(eq(waiverRecords.shopId, shop.id), isNotNull(waiverRecords.signedAt)))
    .limit(1);
  if (!owner || !record?.personId) throw new Error("setup: owner or signed record missing");
  return { db, shop, owner, record: { id: record.id, personId: record.personId } };
}

describe("getSignedWaiverPage", () => {
  it("gives the owner the record, the shop's answers and the medical permissions", async () => {
    const { db, shop, owner, record } = await setup();
    const page = await getSignedWaiverPage(db, {
      shopId: shop.id,
      personId: record.personId,
      recordId: record.id,
      readerPersonId: owner.id,
    });
    expect(page?.waiver).toBeTruthy();
    expect(page?.shopAnswers).not.toBeNull();
    expect(page?.can).toEqual({
      readMedicalAnswers: true,
      openEvaluation: true,
      readMedicalAlert: true,
    });
  });

  it("reads no shop answers and no medical for a reader with no staff role", async () => {
    const { db, shop, record } = await setup();
    const staff = new Set(
      (
        await db
          .select({ id: personRoles.personId })
          .from(personRoles)
          .where(ne(personRoles.role, "diver"))
      ).map((row) => row.id),
    );
    const everyone = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id));
    const reader = everyone.find((row) => !staff.has(row.id));
    if (!reader) throw new Error("setup: no diver-only person");
    const page = await getSignedWaiverPage(db, {
      shopId: shop.id,
      personId: record.personId,
      recordId: record.id,
      readerPersonId: reader.id,
    });
    expect(page?.shopAnswers).toBeNull();
    expect(page?.can.readMedicalAnswers).toBe(false);
  });

  it("is null when the record is not this diver's", async () => {
    const { db, shop, owner, record } = await setup();
    expect(
      await getSignedWaiverPage(db, {
        shopId: shop.id,
        personId: owner.id,
        recordId: record.id,
        readerPersonId: owner.id,
      }),
    ).toBeNull();
  });
});

describe("getSignedRecordsPage", () => {
  it("pins the named record and reads nothing pinned without one", async () => {
    const { db, shop, record } = await setup();
    const input = { page: 1, query: "", view: undefined };
    const pinned = await getSignedRecordsPage(db, shop.id, { ...input, record: record.id });
    expect(pinned.highlighted).toBeTruthy();
    expect(pinned.auditPage.entries.length).toBeGreaterThan(0);
    const plain = await getSignedRecordsPage(db, shop.id, input);
    expect(plain.highlighted).toBeNull();
  });
});

describe("getWaiversPage", () => {
  it("reads the current release and what a new one would cost, never the log", async () => {
    const { db, shop } = await setup();
    const page = await getWaiversPage(db, shop.id);
    expect(page.current).toBeTruthy();
    expect(page.atRisk.divers).toBeGreaterThanOrEqual(0);
    expect(page).not.toHaveProperty("auditPage");
  });
});
