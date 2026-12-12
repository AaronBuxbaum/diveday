import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { recordInPersonWaiver } from "@/db/waivers/waivers-in-person";
import { anonymizeDiver } from "@/features/records/anonymize";
import {
  verifyWaiverIntegrity,
  WAIVER_INTEGRITY_VERSION_ERASED,
} from "@/lib/waivers/waiver-integrity";
import { fileScopedShopContext } from "@/test/db";
import { now, waiverContextFor } from "@/test/substrate-fixtures/db/waivers-test-fixtures";

const waiverContext = waiverContextFor(fileScopedShopContext());

it("re-seals an erased signed release so it still verifies", async () => {
  const { db, shop, booking } = await waiverContext();
  const owner = (await listStaff(db, shop.id)).find((staff) => staff.roles.includes("owner"));
  if (!owner) throw new Error("demo owner missing");
  const signed = await recordInPersonWaiver(db, {
    shopId: shop.id,
    subject: { bookingId: booking.id },
    recordedByPersonId: owner.person.id,
    medicalAttested: true,
    now,
  });
  if (!signed.ok) throw new Error(`desk signature refused: ${signed.reason}`);

  const erased = await anonymizeDiver(db, {
    shopId: shop.id,
    personId: booking.personId,
    actorPersonId: owner.person.id,
  });
  expect(erased.ok).toBe(true);

  const [record] = await db
    .select()
    .from(waiverRecords)
    .where(eq(waiverRecords.id, signed.recordId));
  if (!record) throw new Error("erased release missing");
  expect(record).toMatchObject({
    integrityVersion: WAIVER_INTEGRITY_VERSION_ERASED,
    integrityValid: true,
  });
  expect(verifyWaiverIntegrity(record)).toBe("valid");
});

it("leaves a release whose seal was already broken reading as tampered", async () => {
  const { db, shop, booking } = await waiverContext();
  const owner = (await listStaff(db, shop.id)).find((staff) => staff.roles.includes("owner"));
  if (!owner) throw new Error("demo owner missing");
  const signed = await recordInPersonWaiver(db, {
    shopId: shop.id,
    subject: { bookingId: booking.id },
    recordedByPersonId: owner.person.id,
    medicalAttested: true,
    now,
  });
  if (!signed.ok) throw new Error(`desk signature refused: ${signed.reason}`);
  const [before] = await db
    .update(waiverRecords)
    .set({ signedAt: new Date(now.getTime() - 86_400_000) })
    .where(eq(waiverRecords.id, signed.recordId))
    .returning();
  if (!before) throw new Error("signed release missing");
  expect(verifyWaiverIntegrity(before)).not.toBe("valid");

  const erased = await anonymizeDiver(db, {
    shopId: shop.id,
    personId: booking.personId,
    actorPersonId: owner.person.id,
  });
  expect(erased.ok).toBe(true);

  const [record] = await db
    .select()
    .from(waiverRecords)
    .where(eq(waiverRecords.id, signed.recordId));
  if (!record) throw new Error("erased release missing");
  expect(record).toMatchObject({
    integrityHash: before.integrityHash,
    integrityVersion: before.integrityVersion,
    integrityValid: false,
  });
  expect(verifyWaiverIntegrity(record)).not.toBe("valid");
});
