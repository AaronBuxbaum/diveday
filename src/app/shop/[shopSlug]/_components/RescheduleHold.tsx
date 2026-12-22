"use client";

import { useState } from "react";
import {
  holdSendAction,
  type ReleasedSend,
  releaseHeldSendAction,
  undoHeldSendAction,
} from "@/app/actions/held-sends";
import { type HeldTicket, SendHold } from "@/components/SendHold";
import { buttonClass } from "@/components/ui/button";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/**
 * **The divers hear that the departure moved**. The move already held the notice
 * (`holdRescheduleNotice`); this is the line the board and the trip page draw for it under their
 * saved notice: "Telling 6 divers the new time…" with Undo, then what the send did.
 */
export type RescheduleNoticeSnapshot = {
  ticket: HeldTicket;
  tripId: string;
  placeOnly: boolean;
};

export function RescheduleHold({
  initialNotice,
}: {
  initialNotice: RescheduleNoticeSnapshot | null;
}) {
  // A successful Undo removes the row. Keep this browser's validated snapshot
  // across the action refresh; the server key resets it for another identity.
  const [notice] = useState(initialNotice);
  const [result, setResult] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const t = useStaffTranslations();
  if (!notice) return null;
  const { ticket, tripId, placeOnly } = notice;
  if (result) {
    return (
      <p role="status" className="text-sm">
        {result}
      </p>
    );
  }
  if (gone) return null;
  return (
    <SendHold<Extract<ReleasedSend, { status: "done" }>["outcome"]>
      initialTicket={ticket}
      hold={holdSendAction}
      undo={undoHeldSendAction}
      release={async (id) => {
        const released = await releaseHeldSendAction(id);
        // Already sent from another tab, or by the sweep: nothing to say here.
        if (released.status === "gone") setGone(true);
        return released;
      }}
      onOutcome={(outcome) => {
        if (outcome.kind !== "trip_rescheduled") return;
        const lines = [
          outcome.told > 0
            ? t(placeOnly ? "shared.rescheduleHold.toldPlace" : "shared.rescheduleHold.told", {
                count: outcome.told,
              })
            : null,
          outcome.failed > 0
            ? t("shared.rescheduleHold.someMissed", { count: outcome.failed })
            : null,
        ].filter(Boolean);
        // Nobody left to tell by the time it drained (every seat cancelled or
        // held): nothing happened, and the row says nothing.
        if (lines.length === 0) setGone(true);
        else setResult(lines.join(" "));
      }}
      copy={{
        sendingNow: t(
          placeOnly ? "shared.rescheduleHold.tellingPlace" : "shared.rescheduleHold.telling",
        ),
        undo: t("shared.sendHold.undo"),
      }}
      className="flex flex-wrap items-center gap-3"
    >
      <input type="hidden" name="holdKind" value="trip_rescheduled" />
      <input type="hidden" name="tripId" value={tripId} />
      <span className="text-sm">
        {t(placeOnly ? "shared.rescheduleHold.notToldPlace" : "shared.rescheduleHold.notTold")}
      </span>
      <button type="submit" className={buttonClass({ variant: "secondary", size: "sm" })}>
        {t("shared.rescheduleHold.tellThem")}
      </button>
    </SendHold>
  );
}
