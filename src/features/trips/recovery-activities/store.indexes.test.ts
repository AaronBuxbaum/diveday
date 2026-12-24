import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { classroomFixture } from "./fixture.test-support";
import { createRecoveryActivity, transitionRecoveryActivity } from "./store";

const PERSON = "recovery_activity_participants_person_unique";

describe("classroom recovery writes and their indexes", () => {
  it("words only a spent attempt id, and throws a clash of places", async () => {
    const context = await seededShopContext();
    const { db, create, confirm } = await classroomFixture(context.db, context.shop);
    const invalid = { ok: false, reason: "invalid" };
    const again = () => createRecoveryActivity(db, { ...create, attemptId: randomUUID() });
    expect(
      await whileViolating(db, "recovery_activities", "recovery_activities_pkey", again),
    ).toEqual(invalid);
    const place = () => transitionRecoveryActivity(db, confirm);
    expect(
      await whileViolating(db, "recovery_activity_events", "recovery_activity_events_pkey", place),
    ).toEqual(invalid);
    await expect(
      whileViolating(db, "recovery_activity_participants", PERSON, place),
    ).rejects.toMatchObject(thrownViolation(PERSON));
  });
});
