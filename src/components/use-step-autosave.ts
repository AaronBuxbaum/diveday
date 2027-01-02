"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";

const stepOf = (node: EventTarget | null) =>
  node instanceof Element ? node.closest("section, fieldset") : null;

/**
 * Saves the form around `ref` as it is filled in: at once when focus leaves a section, or
 * `settleMs` after the last answer in it. A submit carries every answer itself, so it drops a
 * waiting save, and losing focus asks for none until an answer changes again: sending the form
 * disables its button, which the browser reports as focus leaving. `stillOurs()` is false once a
 * submit, or the form going, has spoken since.
 */
export function useStepAutosave(
  ref: RefObject<HTMLElement | null>,
  {
    settleMs,
    onEdit,
    save,
  }: {
    settleMs: number;
    onEdit: () => void;
    save: (form: HTMLFormElement, stillOurs: () => boolean) => Promise<void>;
  },
): void {
  const edited = useEffectEvent(onEdit);
  const saveForm = useEffectEvent(save);
  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let generation = 0;
    let sent = false;
    const saveIn = (wait: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const asked = generation;
        void saveForm(form, () => asked === generation);
      }, wait);
    };
    const drop = () => {
      clearTimeout(timer);
      generation += 1;
    };
    const onSubmit = () => {
      sent = true;
      drop();
    };
    const onFocusOut = (event: FocusEvent) => {
      if (sent) return;
      const from = stepOf(event.target);
      if (from && from !== stepOf(event.relatedTarget)) saveIn(0);
    };
    const onChange = () => {
      sent = false;
      edited();
      saveIn(settleMs);
    };
    form.addEventListener("focusout", onFocusOut);
    form.addEventListener("change", onChange);
    form.addEventListener("submit", onSubmit);
    return () => {
      drop();
      form.removeEventListener("focusout", onFocusOut);
      form.removeEventListener("change", onChange);
      form.removeEventListener("submit", onSubmit);
    };
  }, [ref, settleMs]);
}
