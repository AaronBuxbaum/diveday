"use client";

import { createContext, type ReactNode, useActionState, useContext } from "react";
import type { DoctorAnswersState } from "./doctor-core";

const LOCKED: DoctorAnswersState = { status: "locked" };

type Unlock = { state: DoctorAnswersState; submit: (formData: FormData) => void };

const UnlockContext = createContext<Unlock>({ state: LOCKED, submit: () => {} });

/**
 * **What the doctor's sheet may print**: the answers the diver
 * unlocked in this tab, and nothing else.
 *
 * The server never renders an answer (security review of layer r5-3, F1), so
 * the sheet cannot be drawn with them either: it is drawn without, and this
 * holds the unlock's result for it and for `DoctorAnswers` alike. The answers live
 * in this render only, exactly as on screen: a reload, a forwarded link or a
 * second tab prints the sheet that says they are not included.
 */
export function DoctorPaper({
  action,
  children,
}: {
  /** The unlock, bound by the page to its own door's credential. */
  action: (previous: DoctorAnswersState, formData: FormData) => Promise<DoctorAnswersState>;
  children: ReactNode;
}) {
  const [state, submit] = useActionState(action, LOCKED);
  return <UnlockContext.Provider value={{ state, submit }}>{children}</UnlockContext.Provider>;
}

export function useDoctorUnlock(): Unlock {
  return useContext(UnlockContext);
}

/**
 * **The answers on the doctor's sheet**: the unlocked prompts, in the order the unlock returned
 * them, the whole questionnaire once the unlock settled on it, or else the line saying the answers
 * are not in this printout. No control and no date of birth: the sheet only ever reads.
 */
export function SheetAnswers({
  omitted,
  whole,
  note,
}: {
  omitted: string;
  whole: string;
  note: string;
}) {
  const { state: answers } = useDoctorUnlock();
  if (answers.status === "whole") {
    return <p className="mt-2 text-sm">{whole}</p>;
  }
  if (answers.status !== "open") {
    return (
      <p className="mt-2 text-sm text-muted" data-testid="doctor-sheet-answers-omitted">
        {omitted}
      </p>
    );
  }
  return (
    <>
      <ul className="mt-2 flex flex-col gap-2" data-testid="doctor-sheet-answers">
        {answers.items.map((item) => (
          <li key={item.label} className="text-sm">
            <span className="font-semibold">{item.label}</span>
            <span lang="en" className="block">
              {item.prompt}
            </span>
          </li>
        ))}
      </ul>
      {answers.source ? <p className="mt-2 text-xs text-muted">{answers.source}</p> : null}
      <p className="mt-2 text-sm text-muted">{note}</p>
    </>
  );
}
