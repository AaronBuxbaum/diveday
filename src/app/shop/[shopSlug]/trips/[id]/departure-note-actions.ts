"use server";

import { z } from "zod";
import type { HeldTicket } from "@/components/SendHold";
import { getDb } from "@/db/client";
import { holdSend } from "@/db/messages/held-sends";
import {
  checkDepartureNote,
  type DepartureNoteRefusal,
  departureNoteAudience,
} from "@/db/trips/departure-notes";
import { requireStaffSession } from "@/features/accounts/session";
import { readForm, text } from "@/features/platform/form-parse";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { nowMs } from "@/lib/time/clock";

/**
 * The trip page's "Note to everyone" (batch 4, J4): the hold half of a held
 * send. Undo and release are the shared `undoHeldSendAction` /
 * `releaseHeldSendAction`, and the send re-runs every check below when the
 * hold drains. The shop comes off the session, never the form; the trip id is
 * bound by the page.
 */

export type HoldDepartureNoteResult =
  | { ok: true; ticket: HeldTicket }
  | { ok: false; reason: DepartureNoteRefusal | "no_recipients" | "invalid" | "rate_limited" };

const departureNoteForm = z.object({ body: text() });

export async function holdDepartureNoteAction(
  tripId: string,
  formData: FormData,
): Promise<HoldDepartureNoteResult> {
  const session = await requireStaffSession();
  if (!z.uuid().safeParse(tripId).success) return { ok: false, reason: "invalid" };
  // A note goes to everyone on the departure; bound how many one staff member
  // can hold in an hour, like every other one-tap send.
  const sendAllowed = await checkRateLimit(
    rateLimitKey("staff-send", "departure-note", session.user.personId),
    RATE_LIMITS.staffSendByActor,
  );
  if (!sendAllowed.allowed) return { ok: false, reason: "rate_limited" };
  const { body } = readForm(departureNoteForm, formData);
  const db = await getDb();
  const shopId = session.user.shopId;
  const check = await checkDepartureNote(db, { shopId, tripId, body, countHeld: true });
  if (!check.ok) return { ok: false, reason: check.reason };
  if ((await departureNoteAudience(db, shopId, tripId)) === 0) {
    return { ok: false, reason: "no_recipients" };
  }
  const held = await holdSend(db, {
    shopId,
    payload: { kind: "departure_note", tripId, body: check.body },
    actorPersonId: session.user.personId,
  });
  return {
    ok: true,
    ticket: {
      id: held.id,
      runAt: held.runAt.getTime(),
      holdMs: Math.max(0, held.runAt.getTime() - nowMs()),
    },
  };
}
