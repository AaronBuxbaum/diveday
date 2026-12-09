"use server";

import { defineAction, land } from "@/features/platform/server-action";
import { setTrainingPlanAssignment } from "@/features/training/training-plans";
import { uuidParam } from "@/lib/platform/uuid";
import { tripBound, tripConfigGate, tripPage } from "./trip-config";

/** The fields are read raw: anything but an honest pick lands on `training-mark-invalid`. */
export const saveTrainingPlanAction = defineAction({
  gate: tripConfigGate,
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const back = tripPage(ctx, tripId);
    const kind = ctx.form.get("kind");
    const id = ctx.form.get("id");
    const instructor = ctx.form.get("instructor");
    const subjectId = typeof id === "string" ? uuidParam(id) : undefined;
    const teacherId = typeof instructor === "string" && instructor ? uuidParam(instructor) : null;
    if (
      !subjectId ||
      (kind !== "assistant" && kind !== "student") ||
      (instructor !== "" && !teacherId)
    )
      return land(back, "training-mark-invalid");
    const result = await setTrainingPlanAssignment(ctx.db, {
      shopId: ctx.shopId,
      tripId,
      actorPersonId: ctx.personId,
      subject:
        kind === "assistant" ? { kind, personId: subjectId } : { kind, bookingId: subjectId },
      instructorPersonId: teacherId ?? null,
    });
    return result.ok ? land(`${back}#training-plan`) : land(back, "training-mark-invalid");
  },
});
