"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import { useFormStatus } from "react-dom";

export function useFormAnswered(
  answered: boolean,
  run: () => void,
  { evenUnsubmitted = false }: { evenUnsubmitted?: boolean } = {},
): void {
  const { pending } = useFormStatus();
  const submitted = useRef(false);
  const onAnswered = useEffectEvent(run);
  useEffect(() => {
    if (pending) {
      submitted.current = true;
      return;
    }
    if (!answered || !(submitted.current || evenUnsubmitted)) return;
    submitted.current = false;
    onAnswered();
  }, [pending, answered, evenUnsubmitted]);
}
