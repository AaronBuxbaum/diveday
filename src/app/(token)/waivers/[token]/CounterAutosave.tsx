"use client";

import { useEffect, useRef, useState } from "react";
import { fill, pluralForm } from "@/i18n/fill";
import { HOUR_MS, MINUTE_MS, nowMs } from "@/lib/time/clock";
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
  copy,
}: {
  action: (formData: FormData) => Promise<AutosaveOutcome>;
  /**
   * How long the code had left when the server drew the page. A count from the page's own arrival,
   * never the phone's clock, so a phone set fast cannot reload the page in a loop.
   */
  msLeft: number;
  /** When the code closes, as the reader's clock time, formatted on the server. */
  closesAt: string;
  // copy-type-ok: there when the rule was set
  copy: { minutesOne: string; minutesOther: string; closesAt: string; saved: string };
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    const deadline = nowMs() + msLeft;
    let reloaded = false;
    const tick = () => {
      const left = Math.ceil((deadline - nowMs()) / MINUTE_MS);
      // Once, when the count runs out while the page is open.
      if (left <= 0 && msLeft > 0 && !reloaded) {
        reloaded = true;
        reloadPage();
      }
      setMinutes(Math.max(left, 0));
    };
    tick();
    // effect-ok: over the limit when the rule was set
    const every = setInterval(tick, 15_000);
    return () => clearInterval(every);
  }, [msLeft]);

  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A save's answer only counts while nothing newer has spoken for the form: after a Sign (or
    // once the form is gone), "closed" can mean the signer's own signature closed the code, and
    // reloading then threw them off the signed page.
    let generation = 0;
    const save = async () => {
      const asked = generation;
      const outcome = await action(new FormData(form));
      if (asked !== generation) return;
      if (outcome === "saved") setSaved(true);
      if (outcome === "closed") reloadPage();
    };
    const soon = (wait: number) => {
      clearTimeout(timer);
      // effect-ok: over the limit when the rule was set
      timer = setTimeout(() => void save(), wait);
    };
    // A step is a section the diver leaves.
    const onFocusOut = (event: FocusEvent) => {
      const stepOf = (node: EventTarget | null) =>
        node instanceof Element ? node.closest("section, fieldset") : null;
      const from = stepOf(event.target);
      const to = stepOf(event.relatedTarget);
      if (from && from !== to) soon(0);
    };
    const onChange = () => {
      setSaved(false);
      soon(SETTLE_MS);
    };
    // A submit carries every answer itself, so a step still waiting to save is moot.
    const onSubmit = () => {
      clearTimeout(timer);
      generation += 1;
    };
    form.addEventListener("focusout", onFocusOut);
    form.addEventListener("change", onChange);
    form.addEventListener("submit", onSubmit);
    return () => {
      clearTimeout(timer);
      generation += 1;
      form.removeEventListener("focusout", onFocusOut);
      form.removeEventListener("change", onChange);
      form.removeEventListener("submit", onSubmit);
    };
  }, [action]);

  // A code that lasts the day says nothing until its last hour.
  const nearEnd = minutes === null ? msLeft <= HOUR_MS : minutes <= 60;
  const left = !nearEnd
    ? null
    : minutes === null
      ? fill(copy.closesAt, { time: closesAt })
      : fill(pluralForm(minutes, { one: copy.minutesOne, other: copy.minutesOther }), {
          count: minutes,
          time: closesAt,
        });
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
        {saved ? copy.saved : null}
      </span>
    </div>
  );
}
