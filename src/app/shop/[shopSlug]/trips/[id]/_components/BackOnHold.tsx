"use client";

import { useRouter } from "next/navigation";
import {
  holdSendAction,
  type ReleasedSend,
  releaseHeldSendAction,
  undoHeldSendAction,
} from "@/app/actions/held-sends";
import { SendHold } from "@/components/SendHold";
import { buttonClass } from "@/components/ui/button";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

/** "Tell 6 divers", then the hold with Undo; what the send did is the trip page's notice. */
export function BackOnHold({ tripId, count }: { tripId: string; count: number }) {
  const router = useRouter();
  const t = useStaffTranslations();
  return (
    <SendHold<Extract<ReleasedSend, { status: "done" }>["outcome"]>
      hold={holdSendAction}
      undo={undoHeldSendAction}
      release={releaseHeldSendAction}
      onOutcome={(outcome) => {
        if (outcome.redirectTo) router.push(outcome.redirectTo);
      }}
      onHoldError={() => router.refresh()}
      copy={{ sendingNow: t("trips.backOn.telling"), undo: t("shared.sendHold.undo") }}
    >
      <input type="hidden" name="holdKind" value="back_on_notice" />
      <input type="hidden" name="tripId" value={tripId} />
      <button type="submit" className={buttonClass()}>
        {t("trips.backOn.tell", { count })}
      </button>
    </SendHold>
  );
}
