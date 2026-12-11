import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { activityEventsAllAudiences, peopleWithRemoved } from "@/db/schema";
import { nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { recordMedicalAlertTrailLine } from "./medical-alerts";

const ctx = fileScopedShopContext();
const MINUTE_MS = 60_000;

async function twoPeople() {
  const { db, shop } = ctx;
  const [reader, diver] = await db
    .insert(peopleWithRemoved)
    .values([
      { shopId: shop.id, fullName: "Window Reader" },
      { shopId: shop.id, fullName: "Window Diver" },
    ])
    .returning({ id: peopleWithRemoved.id });
  if (!reader || !diver) throw new Error("fixture people missing");
  const read = () =>
    recordMedicalAlertTrailLine(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: reader.id,
      code: "medical_alert_read",
      departureId: null,
    });
  const lines = () =>
    db
      .select({ id: activityEventsAllAudiences.id })
      .from(activityEventsAllAudiences)
      .where(
        and(
          eq(activityEventsAllAudiences.subjectPersonId, diver.id),
          eq(activityEventsAllAudiences.code, "medical_alert_read"),
        ),
      );
  const ageEveryLine = (minutes: number) =>
    db
      .update(activityEventsAllAudiences)
      .set({ occurredAt: new Date(nowMs() - minutes * MINUTE_MS) })
      .where(eq(activityEventsAllAudiences.subjectPersonId, diver.id));
  return { read, lines, ageEveryLine };
}

it("keeps one line for a reader's repeat reads inside ten minutes", async () => {
  const { read, lines, ageEveryLine } = await twoPeople();
  expect(await read()).toBe(true);
  await ageEveryLine(9);
  expect(await read()).toBe(true);
  expect(await lines()).toHaveLength(1);
});

it("writes a new line once the reader's last one is over ten minutes old", async () => {
  const { read, lines, ageEveryLine } = await twoPeople();
  expect(await read()).toBe(true);
  await ageEveryLine(11);
  expect(await read()).toBe(true);
  expect(await lines()).toHaveLength(2);
});
