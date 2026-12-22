"use client";

import { useState } from "react";
import {
  holdSendAction,
  type ReleasedSend,
  releaseHeldSendAction,
  undoHeldSendAction,
} from "@/app/actions/held-sends";
import { type HeldTicket, SendHold } from "@/components/SendHold";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

export type ConditionsNoticeSnapshot = { ticket: HeldTicket; going: boolean };

/**
 * **The divers hear the crew's call** (notifications-11): "Telling divers about the hold…" with
 * Undo under the saved conditions, then what the send did.
 */
export function ConditionsNoticeHold({ initial }: { initial: ConditionsNoticeSnapshot | null }) {
  const [notice] = useState(initial);
  const [result, setResult] = useState<string | null>(null);
  const [undone, setUndone] = useState(false);
  const t = useStaffTranslations();
  if (!notice) return null;
  const { ticket, going } = notice;
  if (result) {
    return (
      <p role="status" className="text-sm">
        {result}
      </p>
    );
  }
  if (undone) {
    return (
      <p role="status" className="text-sm text-muted">
        {t("shared.conditionsHold.notTold")}
      </p>
    );
  }
  return (
    <SendHold<Extract<ReleasedSend, { status: "done" }>["outcome"]>
      initialTicket={ticket}
      hold={holdSendAction}
      undo={async (id) => {
        const taken = await undoHeldSendAction(id);
        if (taken) setUndone(true);
        return taken;
      }}
      release={releaseHeldSendAction}
      onOutcome={(outcome) => {
        if (outcome.kind !== "conditions_notice") return;
        const lines = [
          outcome.told > 0
            ? t(going ? "shared.conditionsHold.toldGoing" : "shared.conditionsHold.toldHold", {
                count: outcome.told,
              })
            : null,
          outcome.failed > 0
            ? t("shared.rescheduleHold.someMissed", { count: outcome.failed })
            : null,
        ].filter(Boolean);
        setResult(lines.join(" ") || t("shared.conditionsHold.notTold"));
      }}
      copy={{
        sendingNow: t(
          going ? "shared.conditionsHold.tellingGoing" : "shared.conditionsHold.tellingHold",
        ),
        undo: t("shared.sendHold.undo"),
      }}
      className="flex flex-wrap items-center gap-3"
    >
      <span className="text-sm">{t("shared.conditionsHold.notTold")}</span>
    </SendHold>
  );
}
