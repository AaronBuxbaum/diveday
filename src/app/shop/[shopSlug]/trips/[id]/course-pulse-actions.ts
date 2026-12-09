"use server";

import { z } from "zod";
import { defineAnswer } from "@/features/platform/server-action";
import {
  type CourseFollowupResult,
  type CourseTeachingNoteResult,
  claimCourseFollowup,
  recordCourseTeachingNote,
} from "@/features/training/course-pulse";
import { shopPath } from "@/lib/platform/staff-notices";
import { tripBound } from "./trip-config";

/** The student row a follow-up claim is bound to. */
const seatBound = z.object({ tripId: z.string(), bookingId: z.string() });

export const saveCourseTeachingNoteAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  takes: "state",
  run: async (ctx, _input, tripId): Promise<CourseTeachingNoteResult> => {
    const session = ctx.session;
    const note = ctx.form.get("note");
    const expectedNote = ctx.form.get("expectedNote");
    if (
      !z.uuid().safeParse(tripId).success ||
      typeof note !== "string" ||
      typeof expectedNote !== "string"
    )
      return { ok: false, reason: "invalid" };
    const result = await recordCourseTeachingNote(ctx.db, {
      shopId: session.user.shopId,
      tripId,
      personId: session.user.personId,
      note: ctx.form.get("intent") === "delete" ? "" : note,
      expectedNote: expectedNote || null,
    });
    if (result.ok) ctx.revalidate(shopPath(session.user.shopSlug, "trips", tripId));
    return result;
  },
});

export const claimCourseFollowupAction = defineAnswer({
  gate: "staff",
  bound: seatBound,
  takes: "state",
  run: async (ctx, _input, seat): Promise<CourseFollowupResult> => {
    const { tripId, bookingId } = seat;
    const session = ctx.session;
    const parsed = z
      .object({
        tripId: z.uuid(),
        bookingId: z.uuid(),
        expectedRevision: z.coerce.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
        intent: z.enum(["claim", "release"]),
      })
      .safeParse({
        tripId,
        bookingId,
        expectedRevision: ctx.form.get("expectedRevision"),
        intent: ctx.form.get("intent"),
      });
    if (!parsed.success) return { ok: false, reason: "unavailable" };
    const result = await claimCourseFollowup(ctx.db, {
      ...parsed.data,
      shopId: session.user.shopId,
      personId: session.user.personId,
    });
    if (result.ok) ctx.revalidate(shopPath(session.user.shopSlug, "trips", tripId));
    return result;
  },
});
