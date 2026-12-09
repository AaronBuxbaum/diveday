"use client";

import { useState } from "react";
import {
  holdSendAction,
  type ReleasedSend,
  releaseHeldSendAction,
  undoHeldSendAction,
} from "@/app/actions/held-sends";
import { rescheduleCountLine } from "@/app/shop/[shopSlug]/_components/reschedule-hold-copy";
import { type HeldTicket, SendHold } from "@/components/SendHold";

export type ConditionsNoticeCopy = {
  locale: string;
  telling: string;
  told: { one: string; other: string };
  someMissed: { one: string; other: string };
  notTold: string;
  undo: string;
};

export type ConditionsNoticeSnapshot = { ticket: HeldTicket; copy: ConditionsNoticeCopy };

/**
 * **The divers hear the crew's call** (notifications-11): "Telling divers about
 * the hold…" with Undo under the saved conditions, then what the send did. The
 * save already held the notice; Undo takes it back, and the call stays saved.
 */
export function ConditionsNoticeHold({ initial }: { initial: ConditionsNoticeSnapshot | null }) {
  const [notice] = useState(initial);
  const [result, setResult] = useState<string | null>(null);
  const [undone, setUndone] = useState(false);
  if (!notice) return null;
  const { ticket, copy } = notice;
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
        {copy.notTold}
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
          outcome.told > 0 ? rescheduleCountLine(copy.told, outcome.told, copy.locale) : null,
          outcome.failed > 0
            ? rescheduleCountLine(copy.someMissed, outcome.failed, copy.locale)
            : null,
        ].filter(Boolean);
        setResult(lines.join(" ") || copy.notTold);
      }}
      copy={{ sendingNow: copy.telling, undo: copy.undo }}
      className="flex flex-wrap items-center gap-3"
    >
      <span className="text-sm">{copy.notTold}</span>
    </SendHold>
  );
}
