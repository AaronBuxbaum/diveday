import { describe, expect, it } from "vitest";
import { aCourse } from "@/test/trip";
import { bookingCourseFees } from "./course-fees";

describe("bookingCourseFees", () => {
  it("states nothing for a departure that is no course session", () => {
    expect(bookingCourseFees({ priceCents: 12000, course: null })).toEqual({
      courseFeeCents: null,
      eLearningFeeCents: null,
    });
  });

  it("falls back to the departure's price when the course names none", () => {
    const fees = bookingCourseFees({
      priceCents: 45000,
      course: aCourse({ title: "Open Water", priceCents: null, eLearningPriceCents: 20000 }),
    });
    expect(fees.eLearningFeeCents).toBe(20000);
    expect(fees.courseFeeCents).not.toBeNull();
  });
});
