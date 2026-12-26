import { describe, expect, it } from "vitest";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { nowDate } from "@/lib/time/clock";
import type { TrainingMarkState } from "@/lib/training/training-mark";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { listCountedAboardBlockedByTrip, trainingDiveOf } from "./aboard-reads";

const ctx = fileScopedShopContext();

const standingMark = (overrides: Partial<Extract<TrainingMarkState, { valid: true }>> = {}) =>
  ({
    valid: true,
    enrollmentBookingId: "enrollment-seat",
    enrollmentTripId: "course-session",
    enrollmentMinorDeclared: false,
    enrollmentCourseTitle: "Advanced Open Water Diver",
    enrollmentCourse: undefined,
    courseInstructorAboard: true,
    ...overrides,
  }) satisfies TrainingMarkState;

describe("trainingDiveOf", () => {
  it("prints a standing mark whose course row could not be read, with no ratio word and a known site", () => {
    expect(trainingDiveOf(standingMark(), false, false)).toEqual({
      courseTitle: "Advanced Open Water Diver",
      instructorAboard: true,
      overRatio: false,
    });
  });

  it("says a course is an introduction, and that nobody knows which dive site it was", () => {
    const enrollmentCourse = {
      intro: true,
      minimumLevel: null,
      certifiesLevel: null,
    } as const;
    expect(trainingDiveOf(standingMark({ enrollmentCourse }), false, true)).toEqual({
      courseTitle: "Advanced Open Water Diver",
      intro: true,
      instructorAboard: true,
      overRatio: false,
      siteAttributionUnknown: true,
    });
  });

  it("prints nothing for a seat whose identity is held", () => {
    expect(trainingDiveOf(standingMark(), true, false)).toBeNull();
  });

  it("prints nothing for no mark", () => {
    expect(trainingDiveOf(undefined, false, false)).toBeNull();
  });
});

describe("listCountedAboardBlockedByTrip", () => {
  it("names each diver's earliest blocked checkpoint, whatever order they were recorded in", async () => {
    const { db, shop } = ctx;
    const trip = await insertTrip(db, shop.id);
    const recorder = await insertPerson(db, shop.id);
    const diver = async () => {
      const person = await insertPerson(db, shop.id);
      return insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: person.id });
    };
    const count = async (
      bookingId: string,
      checkpoints: readonly ("departure" | "after_dive_1" | "after_dive_2")[],
    ) => {
      for (const checkpoint of checkpoints) {
        await seedRollCallEvidence(
          db,
          {
            shopId: shop.id,
            tripId: trip.id,
            bookingId,
            recordedByPersonId: recorder.id,
            status: "boarded",
            readinessStatus: "blocked",
            readinessBlockers: [{ code: "waiver_not_sent" }],
            checkpoint,
            occurredAt: nowDate(),
          },
          { observesPrevious: true },
        );
      }
    };
    const inOrder = await diver();
    const outOfOrder = await diver();
    await count(inOrder.id, ["departure", "after_dive_1", "after_dive_2"]);
    await count(outOfOrder.id, ["after_dive_2", "after_dive_1"]);
    const said = (await listCountedAboardBlockedByTrip(db, shop.id, [trip.id])).get(trip.id);
    expect(said?.get(inOrder.id)?.checkpoint).toBe("departure");
    expect(said?.get(outOfOrder.id)?.checkpoint).toBe("after_dive_1");
  });
});
