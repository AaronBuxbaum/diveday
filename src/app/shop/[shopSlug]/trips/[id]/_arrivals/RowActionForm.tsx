"use client";

import { unstable_rethrow, useRouter } from "next/navigation";
import { type ReactNode, useActionState, useEffect, useRef } from "react";
import { ErrorToast } from "@/components/Toast";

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
  const router = useRouter();
  const scrollY = useRef(0);
  const [result, formAction] = useActionState<RowActionResult, FormData>(
    async (_previous, formData) => {
      onSubmitting?.();
      try {
        await action(formData);
        return { ok: true };
      } catch (error) {
        // Rethrow Next's redirect sentinel before reporting a failed send, so
        // a refused action does not show a contradictory transport message.
        unstable_rethrow(error);
        // Treat the remaining non-redirect rejection as a send failure; server
        // outcome may be unknown, so do not assert whether the mutation committed.
        return { ok: false };
      }
    },
    null,
  );

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!result?.ok) return;
    router.refresh();
    // Refresh is scroll-preserving in Next, and this explicit restoration also covers the browsers
    // that briefly reset the viewport while the server component tree is replaced.
    // allow-effects: over the limit when the rule was set
    window.requestAnimationFrame(() => window.scrollTo({ top: scrollY.current, behavior: "auto" }));
  }, [result, router]);

  return (
    <form
      action={formAction}
      className={className}
      onSubmit={() => {
        scrollY.current = window.scrollY;
      }}
    >
      {children}
      {result?.ok === false ? <ErrorToast message={sendFailedLabel} /> : null}
    </form>
  );
}
