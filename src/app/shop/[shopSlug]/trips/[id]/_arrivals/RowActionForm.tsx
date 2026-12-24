"use client";

import { unstable_rethrow } from "next/navigation";
import { type ReactNode, useActionState } from "react";
import { ErrorToast } from "@/components/Toast";
import { useRefreshKeepingScroll } from "@/components/use-refresh-keeping-scroll";

/** Whether a non-redirect action resolved or rejected; rejection does not reveal server outcome. */
type RowActionResult = { ok: true } | { ok: false } | null;

/** A resolved action triggers a refresh. */
export function RowActionForm({
  action,
  sendFailedLabel,
  onSubmitting,
  className,
  children,
}: {
  /** Any counter mutation. */
  action: (formData: FormData) => Promise<unknown>;
  /** Page-provided message that the send failed; it does not assert mutation outcome. */
  sendFailedLabel: string;
  /**
   * Called inside the action, before the await, for a caller holding optimistic state of its own.
   */
  onSubmitting?: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { keepScroll, refresh } = useRefreshKeepingScroll();
  const [result, formAction] = useActionState<RowActionResult, FormData>(
    async (_previous, formData) => {
      onSubmitting?.();
      try {
        await action(formData);
      } catch (error) {
        // Rethrow Next's redirect sentinel before reporting a failed send, so
        // a refused action does not show a contradictory transport message.
        unstable_rethrow(error);
        // Treat the remaining non-redirect rejection as a send failure; server
        // outcome may be unknown, so do not assert whether the mutation committed.
        return { ok: false };
      }
      refresh();
      return { ok: true };
    },
    null,
  );

  return (
    <form action={formAction} className={className} onSubmit={keepScroll}>
      {children}
      {result?.ok === false ? <ErrorToast message={sendFailedLabel} /> : null}
    </form>
  );
}
