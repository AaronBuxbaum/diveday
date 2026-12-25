"use client";

import { useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { useMinutesLeft } from "@/components/use-minutes-left";
import { useStepAutosave } from "@/components/use-step-autosave";
import { HOUR_MS } from "@/lib/time/clock";
import { reloadPage } from "./reload-page";

type AutosaveOutcome = "saved" | "skipped" | "closed" | "rate";

/** How long after the last answer a step is saved, when focus never leaves it. */
const SETTLE_MS = 2_000;

/**
 * **A counter code's time left, and its draft saved on each step**. A counter QR lasts half an hour
 * from when it was shown, so a slow
 * signer (a parent and a child, one phone) is told how long they have, and
 * every finished step is saved as they go, with no navigation: when focus
 * leaves a section, or a little after the last answer in it. A code that has
 * closed reloads the page, which then says to ask the staff for a fresh one.
 *
 * Pure enhancement: with no JavaScript the form still signs, and the line
 * says the clock time the code closes, rendered on the server.
 */
export function CounterAutosave({
  action,
  msLeft,
  closesAt,
}: {
  action: (formData: FormData) => Promise<AutosaveOutcome>;
  /**
   * How long the code had left when the server drew the page. A count from the page's own arrival,
   * never the phone's clock, so a phone set fast cannot reload the page in a loop.
   */
  msLeft: number;
  /** When the code closes, as the reader's clock time, formatted on the server. */
  closesAt: string;
}) {
  const t = useTranslations("waiver.counter");
  const ref = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState(false);

  const minutes = useMinutesLeft(msLeft, reloadPage);
  useStepAutosave(ref, {
    settleMs: SETTLE_MS,
    onEdit: () => setSaved(false),
    // After a Sign, "closed" can mean the signer's own signature closed the code, and reloading
    // then threw them off the signed page.
    save: async (form, stillOurs) => {
      const outcome = await action(new FormData(form));
      if (!stillOurs()) return;
      if (outcome === "saved") setSaved(true);
      if (outcome === "closed") reloadPage();
    },
  });

  // A code that lasts the day says nothing until its last hour.
  const nearEnd = minutes === null ? msLeft <= HOUR_MS : minutes <= 60;
  const left = !nearEnd
    ? null
    : minutes === null
      ? t("closesAt", { time: closesAt })
      : t("minutes", { count: minutes, time: closesAt });
  return (
    <div
      ref={ref}
      // One line, always held: "Saved." comes and goes as the signer answers,
      // and a line that opened and closed under the Sign block moved the page
      // at the bottom of its scroll, so a tap on the guardian's box (whose
      // press blurs the last field and clears "Saved.") landed beside it.
      className="mt-1 min-h-5 text-sm text-muted"
      data-testid="counter-time-left"
      // Drawn once React owns the page: the first tick has run, so the
      // form's draft listeners are on. A press before this can be lost.
      data-hydrated={minutes !== null ? "true" : undefined}
    >
      {left ? <span>{left}</span> : null}
      {/* Always in the page, so a screen reader hears "Saved." when it fills. */}
      <span role="status" className="ms-2">
        {saved ? t("saved") : null}
      </span>
    </div>
  );
}
