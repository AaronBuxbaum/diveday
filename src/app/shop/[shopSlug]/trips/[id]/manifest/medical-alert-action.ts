"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { canPersonReadMedicalAlertOnTrip } from "@/db/accounts/authz";
import {
  emergencyReadMedicalAlert,
  medicalAlertForSeat,
  recordMedicalAlertTrailLine,
} from "@/db/safety/medical-alerts";
import { isCrossSiteHeaders } from "@/features/platform/same-origin";
import { defineAnswer } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";

/** One seat on one departure; ids that are not uuids are refused like any other miss. */
const seatBound = z.object({ tripId: z.string(), bookingId: z.string() });

export type ShowSeatMedicalAlertResult =
  | { ok: true; text: string }
  /** `reason` only on the emergency read, and only for its window (`emergencyReadMedicalAlert`). */
  | { ok: false; reason?: "not_yet" | "closed" };

/**
 * **Opening a diver's medical alert on the manifest or roll call**. The chip on the row says one
 * exists to every staffer; the words
 * leave the server only here, for the owner, a manager, or a staffer on this
 * departure's crew right now (`canPersonReadMedicalAlertOnTrip`, re-read on
 * every tap), and only for a seat booked on this departure.
 *
 * The read goes on the diver's trail (`medical_alert_read`) before the words
 * are handed back, the way "Show answers" records `medical_answers_read`; a
 * trail that refuses the line shows nothing. One line per reader, diver and
 * departure within ten minutes (`recordMedicalAlertTrailLine`); every tap
 * still gets the words. A page render never writes it and never carries them.
 * Every refusal is the same `{ ok: false }`.
 */
export const showSeatMedicalAlertAction = defineAnswer({
  gate: "staff",
  bound: seatBound,
  async run({ db, shopId, personId }, _input, bound): Promise<ShowSeatMedicalAlertResult> {
    const trip = uuidParam(bound.tripId);
    const seat = uuidParam(bound.bookingId);
    if (!trip || !seat) return { ok: false };
    if (!(await canPersonReadMedicalAlertOnTrip(db, { shopId, personId, tripId: trip })))
      return { ok: false };
    const alert = await medicalAlertForSeat(db, { shopId, tripId: trip, bookingId: seat });
    if (!alert) return { ok: false };
    const recorded = await recordMedicalAlertTrailLine(db, {
      shopId,
      personId: alert.personId,
      actorPersonId: personId,
      code: "medical_alert_read",
      departureId: trip,
    });
    if (!recorded) return { ok: false };
    return { ok: true, text: alert.text };
  },
});

/**
 * **"Emergency: show the alert"**, confirmed (H-20261023-medical-alert-for-the). Offered in the
 * reveal sheet to a staffer the crew rule refuses,
 * while the trip's days have not ended; this re-checks everything on the
 * server (`emergencyReadMedicalAlert`): an active staffer of this shop, the
 * days of the trip in the shop's zone, the seat on this departure. The read
 * goes on the diver's trail as `medical_alert_emergency_read` first, every
 * confirm its own line, and the owner's Monday email lists last week's.
 * Signed-in staff only, so no bearer page reaches it; a cross-site call is
 * refused before anything is read, by the same rule the
 * print with medical alerts and the offline route ask (`isCrossSiteHeaders`,
 * on top of Next's own server-action check). A refusal names the window when
 * that is the reason (`not_yet`, `closed`), and is otherwise a bare
 * `{ ok: false }`.
 */
export const emergencyShowSeatMedicalAlertAction = defineAnswer({
  gate: "staff",
  bound: seatBound,
  async run({ db, shopId, personId }, _input, bound): Promise<ShowSeatMedicalAlertResult> {
    if (isCrossSiteHeaders(await headers())) return { ok: false };
    const trip = uuidParam(bound.tripId);
    const seat = uuidParam(bound.bookingId);
    if (!trip || !seat) return { ok: false };
    return emergencyReadMedicalAlert(db, {
      shopId,
      tripId: trip,
      bookingId: seat,
      readerId: personId,
    });
  },
});
