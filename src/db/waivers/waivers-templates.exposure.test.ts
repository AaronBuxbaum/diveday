import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { peopleWithRemoved, waiverRecords } from "@/db/schema";
import { DAY_MS, HOUR_MS } from "@/lib/time/clock";
import { isCompletedWaiverCurrent } from "@/lib/waivers/waivers";
import { fileScopedShopContext } from "@/test/db";
import { now } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import { getCurrentWaiverTemplate, standingWaiverExposure } from "./waivers-templates";

const ctx = fileScopedShopContext();
const ago = (ms: number) => new Date(now.getTime() - ms);

type Shape = Partial<typeof waiverRecords.$inferInsert>;

const SHAPES: ReadonlyArray<[string, boolean, (generation: number) => Shape]> = [
  ["a clean signature", true, () => ({ status: "completed", signedAt: ago(10 * DAY_MS) })],
  [
    "a signature on older terms",
    false,
    (generation) => ({
      status: "completed",
      signedAt: ago(10 * DAY_MS),
      templateGeneration: generation - 1,
    }),
  ],
  [
    "an import on older terms",
    false,
    (generation) => ({
      status: "completed",
      signatureMethod: "imported",
      signedAt: ago(10 * DAY_MS),
      templateGeneration: generation - 1,
    }),
  ],
  ["an aged-out signature", false, () => ({ status: "completed", signedAt: ago(400 * DAY_MS) })],
  [
    "a superseded signature",
    false,
    () => ({ status: "completed", signedAt: ago(10 * DAY_MS), supersededAt: ago(DAY_MS) }),
  ],
  [
    "a cleared referral",
    true,
    () => ({
      status: "medical_review",
      signedAt: ago(10 * DAY_MS),
      medicalReviewRequired: true,
      medicalClearedAt: ago(5 * DAY_MS),
      medicalClearancePhysicianName: "Dr. Reef",
      medicalClearanceEvaluatedOn: ago(6 * DAY_MS)
        .toISOString()
        .slice(0, 10),
    }),
  ],
  [
    "a referral still parked",
    false,
    () => ({ status: "medical_review", signedAt: ago(10 * DAY_MS), medicalReviewRequired: true }),
  ],
  [
    "a referral cleared on an old evaluation",
    false,
    () => ({
      status: "completed",
      signedAt: ago(10 * DAY_MS),
      medicalReviewRequired: true,
      medicalClearedAt: ago(5 * DAY_MS),
      medicalClearancePhysicianName: "Dr. Reef",
      medicalClearanceEvaluatedOn: ago(400 * DAY_MS)
        .toISOString()
        .slice(0, 10),
    }),
  ],
  [
    "a signature dated ahead of the clock",
    false,
    () => ({ status: "completed", signedAt: ago(-DAY_MS) }),
  ],
  [
    "a signature dated after it reached the shop",
    false,
    () => ({ status: "completed", signedAt: ago(DAY_MS), completedAt: ago(3 * DAY_MS) }),
  ],
  [
    "a completion with no signing date",
    true,
    () => ({ status: "completed", signedAt: null, completedAt: ago(2 * HOUR_MS) }),
  ],
  ["a pending request", false, () => ({ status: "pending", signedAt: null, completedAt: null })],
];

describe("standingWaiverExposure counts what isCompletedWaiverCurrent calls standing", () => {
  it.each(SHAPES)("%s", async (_name, counted, shape) => {
    const { db, shop } = ctx;
    const template = await getCurrentWaiverTemplate(db, shop.id);
    if (!template) throw new Error("demo waiver template missing");
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Exposure Diver" })
      .returning();
    if (!person) throw new Error("person insert failed");
    const before = (await standingWaiverExposure(db, shop.id, now)).divers;
    const [inserted] = await db
      .insert(waiverRecords)
      .values({
        shopId: shop.id,
        personId: person.id,
        templateId: template.id,
        templateTitle: template.title,
        templateVersion: template.version,
        templateGeneration: template.materialGeneration,
        templateBody: template.body,
        signedName: "Exposure Diver",
        signatureMethod: "drawn",
        completedAt: ago(DAY_MS),
        ...shape(template.materialGeneration),
        ...(shape(template.materialGeneration).medicalClearedAt
          ? { medicalClearedByPersonId: person.id }
          : {}),
      })
      .returning();
    if (!inserted) throw new Error("waiver insert failed");
    const [record] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, inserted.id));
    if (!record) throw new Error("waiver read failed");
    if (record.signatureMethod !== "imported")
      expect(isCompletedWaiverCurrent(record, template.materialGeneration, now)).toBe(counted);
    const after = (await standingWaiverExposure(db, shop.id, now)).divers;
    expect(after - before).toBe(counted ? 1 : 0);
  });
});
