"use server";

import { z } from "zod";
import { issueCourseCode, releaseCourseCode } from "@/db/training/course-codes";
import { formValue, text } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";
import { requireRosterBooking } from "./roster-booking";
import { tripBound, tripPage } from "./trip-config";

const elearningCodeForm = z.object({ bookingId: text(), give: formValue() });

/**
 * **Hand a student an eLearning code from the roster, or take theirs back into stock** (ADR
 * 20261120-course-elearning-codes). Any live staffer, like the materials tick: the desk that hears
 * "I never got my code" is not always the instructor. The writer refuses a departure with no course
 * and another shop's seat, and an empty stock says so rather than failing. Informs, never gates.
 */
export const setElearningCodeAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: elearningCodeForm,
  run: async (ctx, fields, tripId) => {
    const back = tripPage(ctx, tripId);
    const { db, shopId, personId } = ctx;
    const bookingId = fields.bookingId;
    if (!uuidParam(tripId) || !uuidParam(bookingId)) return land(back);
    await requireRosterBooking(db, shopId, tripId, bookingId, back);
    if (fields.give === "true") {
      const outcome = await issueCourseCode(db, { shopId, bookingId, staffPersonId: personId });
      const code = outcome.ok
        ? "code-given"
        : outcome.reason === "none_left"
          ? "code-none-left"
          : "invalid";
      return land(back, code, { extra: { bid: bookingId } });
    }
    await releaseCourseCode(db, { shopId, bookingId });
    return land(back, "code-released", { extra: { bid: bookingId } });
  },
});
