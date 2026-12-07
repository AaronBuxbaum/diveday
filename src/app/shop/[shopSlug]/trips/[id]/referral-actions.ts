"use server";

import { z } from "zod";
import { text } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { parseReferralPaper } from "@/features/training/referral-student";
import { markReferralStudent, recordReferralPaper } from "@/features/training/referral-students";
import { uuidParam } from "@/lib/platform/uuid";
import { requireRosterBooking } from "./roster-booking";
import { tripBound, tripPage } from "./trip-config";

const referralForm = z.object({ bookingId: text(), act: text(), paper: text() });

/**
 * **A referral student, from the course session's roster**:
 * mark the seat as finished theory and pool elsewhere, take that back, or tick
 * one of the two papers the desk collects. Any live staffer of the shop may,
 * as with the materials tick: the desk is who takes the papers. The writers
 * refuse a departure with no course and a seat of another shop.
 */
export const referralStudentAction = defineAction({
  gate: "staff",
  bound: tripBound,
  input: referralForm,
  run: async (ctx, fields, tripId) => {
    const back = tripPage(ctx, tripId);
    const { db, shopId, personId } = ctx;
    const bookingId = fields.bookingId;
    if (!uuidParam(tripId) || !uuidParam(bookingId)) return land(back);
    await requireRosterBooking(db, shopId, tripId, bookingId, back);
    const base = { shopId, bookingId, staffPersonId: personId };
    const paper = parseReferralPaper(fields.paper);
    const outcome =
      fields.act === "mark" || fields.act === "unmark"
        ? await markReferralStudent(db, { ...base, referred: fields.act === "mark" })
        : paper && (fields.act === "collect" || fields.act === "uncollect")
          ? await recordReferralPaper(db, { ...base, paper, collected: fields.act === "collect" })
          : ({ ok: false, reason: "not_found" } as const);
    const notice = outcome.ok
      ? "referral-saved"
      : outcome.reason === "not_a_course_session"
        ? "referral-not-a-course"
        : "invalid";
    return land(back, notice, { extra: { bid: bookingId } });
  },
});
