import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { waiverTemplates } from "@/db/schema";
import { mustExist } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { insertPerson, insertShop, insertWaiverRecord } from "@/test/rows";
import { type DraftDoor, readWaiverDraft, recordDoorDraft } from "./waiver-drafts";

const ctx = fileScopedShopContext();

it("saves a draft of the shop's own release, and nothing for another shop's", async () => {
  const { db, shop } = ctx;
  const other = await insertShop(db);
  const person = await insertPerson(db, shop.id);
  const [found] = await db
    .select({ id: waiverTemplates.id })
    .from(waiverTemplates)
    .where(eq(waiverTemplates.shopId, shop.id));
  const template = mustExist(found, "the demo shop's waiver");
  const record = await insertWaiverRecord(db, {
    shopId: shop.id,
    personId: person.id,
    templateId: template.id,
  });
  const own: DraftDoor = { shopId: shop.id, recordId: record.id, door: "thread", linkId: null };
  const foreign: DraftDoor = { ...own, shopId: other.id };
  const typed = {
    signerName: "Dana Diver",
    acknowledged: true,
    medicalAnswers: { questionnaireId: "test", questionnaireVersion: 1, responses: {} },
    now: new Date("2026-06-01T12:00:00Z"),
  };

  await recordDoorDraft(db, foreign, typed);
  expect(await readWaiverDraft(db, foreign)).toBeNull();
  expect(await readWaiverDraft(db, own)).toBeNull();

  await recordDoorDraft(db, own, typed);
  expect(await readWaiverDraft(db, own)).toMatchObject({ signerName: "Dana Diver" });
});
