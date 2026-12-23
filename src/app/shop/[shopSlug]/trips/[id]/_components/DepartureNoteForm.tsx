"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { releaseHeldSendAction, undoHeldSendAction } from "@/app/actions/held-sends";
import { SendHold } from "@/components/SendHold";
import { buttonClass } from "@/components/ui/button";
import { Field, FieldActions, FormStatus, textareaClassFor } from "@/components/ui/form";
import { sayWords, sendLimitWords } from "@/i18n/shared-sentences";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { keysOf } from "@/lib/platform/typed-record";
import {
  DEPARTURE_NOTE_MAX,
  DEPARTURE_NOTES_PER_DEPARTURE,
  departureNoteProblem,
  foldDepartureNote,
} from "@/lib/trips/departure-notes";
import type { HoldDepartureNoteResult } from "../departure-note-actions";

/** Carries a refused hold's reason from the action's result to `onHoldError`. */
class HoldRefused extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
  }
}

const REFUSAL_KEYS = {
  empty: "desk.departureNote.refusals.empty",
  too_long: "desk.departureNote.refusals.tooLong",
  cancelled: "desk.departureNote.refusals.cancelled",
  past: "desk.departureNote.refusals.past",
  no_recipients: "desk.departureNote.refusals.noRecipients",
  other: "desk.departureNote.refusals.other",
} as const;

function refusalText(t: ReturnType<typeof useStaffTranslations>, reason: string): string {
  if (reason === "limit") {
    return t("desk.departureNote.refusals.limit", { max: DEPARTURE_NOTES_PER_DEPARTURE });
  }
  if (reason === "rate_limited") return sayWords(t, sendLimitWords("notes"));
  const known = keysOf(REFUSAL_KEYS).find((candidate) => candidate === reason);
  return t(known ? REFUSAL_KEYS[known] : REFUSAL_KEYS.other);
}

/**
 * The box and the button behind "Note to everyone": a held send like every other
 * message a staffer can take back, so the tap shows "Sending…" with Undo for eight seconds before
 * anything leaves.
 */
export function DepartureNoteForm({
  hold,
}: {
  hold: (formData: FormData) => Promise<HoldDepartureNoteResult>;
}) {
  const router = useRouter();
  const t = useStaffTranslations();
  const [body, setBody] = useState("");
  const [status, setStatus] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const problem = body.trim() === "" ? null : departureNoteProblem(body);
  const left = DEPARTURE_NOTE_MAX - foldDepartureNote(body).length;

  return (
    <SendHold
      hold={async (formData) => {
        setStatus(null);
        const result = await hold(formData);
        if (!result.ok) throw new HoldRefused(result.reason);
        return result.ticket;
      }}
      onHoldError={(error) =>
        setStatus({
          tone: "danger",
          text: refusalText(t, error instanceof HoldRefused ? error.reason : "other"),
        })
      }
      undo={undoHeldSendAction}
      release={releaseHeldSendAction}
      onOutcome={(outcome) => {
        if (outcome.kind !== "departure_note") return;
        if (outcome.outcome.ok) {
          setBody("");
          setStatus({
            tone: "success",
            text: t("desk.departureNote.sent", {
              delivered: outcome.outcome.delivered,
              recipients: outcome.outcome.recipients,
            }),
          });
        } else {
          setStatus({ tone: "danger", text: refusalText(t, outcome.outcome.reason) });
        }
        router.refresh();
      }}
      copy={{ sendingNow: t("words.busy.sending"), undo: t("shared.sendHold.undo") }}
      className="space-y-3"
    >
      <Field
        label={t("desk.departureNote.label")}
        aside={
          <span className="text-xs text-muted tabular-nums">
            {t("desk.departureNote.left", { left })}
          </span>
        }
      >
        <textarea
          rows={2}
          name="body"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          maxLength={DEPARTURE_NOTE_MAX * 2}
          required
          aria-invalid={problem ? true : undefined}
          className={textareaClassFor(2)}
          data-testid="departure-note-body"
        />
      </Field>
      <FieldActions>
        <button
          type="submit"
          disabled={problem !== null}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("desk.departureNote.submit")}
        </button>
        {problem ? (
          <FormStatus tone="danger">{refusalText(t, problem)}</FormStatus>
        ) : status ? (
          <FormStatus tone={status.tone}>{status.text}</FormStatus>
        ) : null}
      </FieldActions>
    </SendHold>
  );
}
