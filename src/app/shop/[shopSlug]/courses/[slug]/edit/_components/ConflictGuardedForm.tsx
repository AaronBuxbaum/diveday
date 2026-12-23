"use client";

import { useActionState, useEffect, useRef } from "react";
import { ShopNotice } from "@/components/ui/outcome";
import {
  type FormControlSnapshot,
  isFormControl,
  snapshotFormControls,
} from "./form-control-snapshot";

export type SaveResult = { ok: false; reason: "conflict" } | null;

/** **The form, and the one refusal that must not cost the writer their work.** */
export function ConflictGuardedForm({
  action,
  conflictMessage,
  reloadLabel,
  className,
  children,
}: {
  action: (formData: FormData) => Promise<SaveResult>;
  conflictMessage: string;
  reloadLabel: string;
  className?: string;
  children: React.ReactNode;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const typed = useRef<FormControlSnapshot[] | null>(null);
  const [result, formAction] = useActionState<SaveResult, FormData>(
    async (_previous, formData) => action(formData),
    null,
  );

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (result?.reason !== "conflict") return;
    const form = formRef.current;
    const saved = typed.current;
    if (!form || !saved) return;
    // Addressed by name *and* position, because a repeated name is how the day-by-day plan and the
    // FAQ are posted — restoring by name alone would put every day's title in the first day's box.
    const seen = new Map<string, number>();
    for (const field of Array.from(form.elements)) {
      if (!isFormControl(field) || !field.name) continue;
      if (field instanceof HTMLInputElement && field.type === "file") continue;
      const index = seen.get(field.name) ?? 0;
      seen.set(field.name, index + 1);
      const was = saved.find((item) => item.name === field.name && item.index === index);
      if (!was) continue;
      if (
        field instanceof HTMLInputElement &&
        (field.type === "checkbox" || field.type === "radio")
      )
        field.checked = was.checked;
      else field.value = was.value;
    }
  }, [result]);

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={(event) => {
        typed.current = snapshotFormControls(event.currentTarget);
      }}
      className={className}
    >
      {/* Always rendered, empty or not: a slot that comes and goes shifts every
          sibling's position, and React reconciles a keyless list by index. */}
      <div aria-live="polite">
        {result?.reason === "conflict" ? (
          // `role="alert"` because the writer's eyes are on the field they were typing in, and this
          // is the one thing that changed.
          <ShopNotice tone="warning" role="alert">
            {conflictMessage}{" "}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="font-medium text-primary underline underline-offset-2"
            >
              {reloadLabel}
            </button>
          </ShopNotice>
        ) : null}
      </div>
      {children}
    </form>
  );
}
