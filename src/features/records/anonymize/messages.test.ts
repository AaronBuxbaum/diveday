import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { waiverRecords } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { issueWaiverRecord, recordWaiverDeliveryAttempt } from "@/db/waivers/waiver-records";
import { anonymizeDiver } from "@/features/records/anonymize";
import { fileScopedShopContext } from "@/test/db";
import { waiverContextFor } from "@/test/substrate-fixtures/db/waivers-test-fixtures";

const waiverContext = waiverContextFor(fileScopedShopContext());

it("rewrites the WhatsApp message id kept on an erased diver's release", async () => {
  const { db, shop, booking, template } = await waiverContext();
  const owner = (await listStaff(db, shop.id)).find((staff) => staff.roles.includes("owner"));
  if (!owner) throw new Error("demo owner missing");
  const record = await issueWaiverRecord(db, {
    shopId: shop.id,
    bookingId: booking.id,
    personId: booking.personId,
    templateId: template.id,
    templateTitle: template.title,
    templateVersion: template.version,
    templateGeneration: template.materialGeneration,
    templateBody: template.body,
  });
  if (!record) throw new Error("no release issued");
  await recordWaiverDeliveryAttempt(
    db,
    { waiverRecordId: record.id, shopId: shop.id },
    { deliveryStatus: "sent", deliveryProviderMessageId: "wamid.HBgLMTU1NTEyMzQ1Njc" },
  );

  const erased = await anonymizeDiver(db, {
    shopId: shop.id,
    personId: booking.personId,
    actorPersonId: owner.person.id,
  });
  expect(erased.ok).toBe(true);

  const [row] = await db
    .select({ id: waiverRecords.deliveryProviderMessageId })
    .from(waiverRecords)
    .where(eq(waiverRecords.id, record.id));
  expect(row?.id).toMatch(/^wamid\.[0-9a-f]{64}$/);
});
