"use server";

import QRCode from "qrcode";
import { z } from "zod";
import { defineAnswer } from "@/features/platform/server-action";
import { issueCounterCourseForms } from "@/features/training/course-counter-qr";
import { courseFormsLinkPath } from "@/lib/bookings/booking-capabilities";
import { publicAppUrl } from "@/lib/messages/notifications";
import { uuidParam } from "@/lib/platform/uuid";

/** The seat the desk picked; `guardianPresent` is what the desk confirmed before asking. */
const seatBound = z.object({
  tripId: z.string(),
  bookingId: z.string(),
  guardianPresent: z.boolean().optional(),
});

/** One forms-only capability, encoded locally; the raw URL never becomes UI copy. */
export const issueCourseFormQrAction = defineAnswer({
  gate: "staff",
  bound: seatBound,
  run: async (
    { db, shopId },
    _input,
    { tripId, bookingId },
  ): Promise<{ ok: true; qr: string } | { ok: false }> => {
    const origin = publicAppUrl();
    if (!origin || !uuidParam(tripId) || !uuidParam(bookingId)) return { ok: false };
    const issued = await issueCounterCourseForms(db, { shopId, tripId, bookingId });
    if (!issued) return { ok: false };
    const url = new URL(courseFormsLinkPath(issued.token), `${origin}/`).toString();
    return { ok: true, qr: await QRCode.toDataURL(url, { margin: 4, width: 256 }) };
  },
});
