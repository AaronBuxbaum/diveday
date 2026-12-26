"use client";

import { useActionState, useRef } from "react";
import { ShopNotice } from "@/components/ui/outcome";
import { TapButton } from "@/components/ui/TapButton";
import { useFormPutBack } from "@/components/use-form-put-back";
import {
  controlsWithSnapshots,
  type FormControlSnapshot,
  snapshotFormControls,
  writeSnapshot,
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

  useFormPutBack(formRef, result?.reason === "conflict" ? result : null, (form) => {
    for (const { field, was } of controlsWithSnapshots(form, typed.current ?? [])) {
      writeSnapshot(field, was);
    }
  });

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
            <TapButton
              onClick={() => window.location.reload()}
              className="font-medium text-primary underline underline-offset-2"
            >
              {reloadLabel}
            </TapButton>
          </ShopNotice>
        ) : null}
      </div>
      {children}
    </form>
  );
}
