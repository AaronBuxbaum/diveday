"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";

export function useForgetOnLanding(landing: string | null, forget: () => void): void {
  const onLanded = useEffectEvent(forget);
  useEffect(() => {
    if (landing !== null) onLanded();
  }, [landing]);
}

type KeptAnswer = { key: string | null; restoring: boolean; restore: () => void };

export function useRestoreOnRefusal({ key, restoring, restore }: KeptAnswer): void {
  const onRefused = useEffectEvent(restore);
  useEffect(() => {
    if (key !== null && restoring) onRefused();
  }, [key, restoring]);
}

export function useKeptForm(
  anchor: RefObject<HTMLElement | null>,
  { keep, ...answer }: KeptAnswer & { keep?: (form: HTMLFormElement) => void },
): void {
  useRestoreOnRefusal(answer);
  const { key, restoring } = answer;
  const onReturned = useEffectEvent(answer.restore);
  const onKeep = useEffectEvent((form: HTMLFormElement) => keep?.(form));
  useEffect(() => {
    const form = anchor.current?.closest("form");
    if (!form || key === null) return;
    const onSubmit = () => onKeep(form);
    let frame = 0;
    const onReset = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (restoring) onReturned();
      });
    };
    form.addEventListener("submit", onSubmit);
    form.addEventListener("reset", onReset);
    return () => {
      cancelAnimationFrame(frame);
      form.removeEventListener("submit", onSubmit);
      form.removeEventListener("reset", onReset);
    };
  }, [anchor, key, restoring]);
}
