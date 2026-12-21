import { useActionState, useState } from "react";

/** `useActionState` plus how many times it ran, to key a refusal toast so each refusal is said. */
export function useCountedAction<Result>(
  action: (previous: Awaited<Result>, formData: FormData) => Result | Promise<Result>,
  initial: Awaited<Result>,
) {
  const [attempts, setAttempts] = useState(0);
  const [result, formAction, isPending] = useActionState<Result, FormData>((previous, formData) => {
    setAttempts((count) => count + 1);
    return action(previous, formData);
  }, initial);
  return { result, formAction, isPending, attempts };
}
