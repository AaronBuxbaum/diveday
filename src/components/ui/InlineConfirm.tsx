"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { SubmitButton } from "@/components/SubmitButton";
import { type ButtonSize, buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";

type SharedProps = {
  triggerLabel: React.ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  triggerClassName?: string;
  /** Defaults to `triggerClassName`. */
  confirmClassName?: string;
  /** For when the visible label repeats elsewhere on the page. */
  ariaLabel?: string;
  /** Reverts to idle after this long untouched; off by default, for a trigger with no visible cancel. */
  autoResetMs?: number;
  confirmFields?: Record<string, string>;
  /**
   * The confirm's own action, when it sits in another action's form (a row's Delete beside its
   * Save): armed only, with `formNoValidate`, so a half-typed edit never blocks it.
   */
  formAction?: (formData: FormData) => void | Promise<void>;
};

type MessageModeProps = SharedProps & {
  /** Shown once armed; its presence selects the full shape. */
  message: string;
  /** A fact to weigh, printed muted under the question. */
  evidence?: string;
  /** A choice riding on the confirm, posted with it as part of the surrounding form. */
  extra?: React.ReactNode;
  cancelLabel: string;
  /** The armed Cancel's size, matching the confirm beside it. */
  size?: ButtonSize;
};

type CompactModeProps = SharedProps & {
  message?: undefined;
  evidence?: undefined;
  extra?: undefined;
  cancelLabel?: undefined;
  size?: undefined;
};

export type InlineConfirmProps = MessageModeProps | CompactModeProps;

/**
 * Two-step in-page confirmation for an irreversible submit or a send (docs/design/principles.md §7),
 * in the shop's locale, where `window.confirm` cannot be. Unarmed it is a plain `type="button"`, so
 * nothing is sent until the second tap. With a `message` arming reveals a block with an explicit
 * Cancel; without one the trigger swaps in place and Escape, blur or `autoResetMs` disarm it.
 */
export function InlineConfirm(props: InlineConfirmProps) {
  const {
    triggerLabel,
    confirmLabel,
    pendingLabel,
    triggerClassName,
    confirmClassName,
    ariaLabel,
    autoResetMs,
    confirmFields,
    formAction,
    message,
    evidence,
    extra,
    cancelLabel,
    size = "sm",
  } = props;
  const [armed, setArmed] = useState(false);
  // In another action's form, only this action's submit is this control's.
  const status = useFormStatus();
  const pending = status.pending && (formAction === undefined || status.action === formAction);
  const resetTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasPending = useRef(false);
  const restoreFocus = useRef(false);

  // Disarm once the guarded submit lands, or it keeps re-asking an answered question.
  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      return;
    }
    if (!wasPending.current) return;
    wasPending.current = false;
    restoreFocus.current = true;
    setArmed(false);
  }, [pending]);

  // Then return focus to the trigger, which exists only after the disarm renders.
  useEffect(() => {
    if (armed || !restoreFocus.current) return;
    restoreFocus.current = false;
    triggerRef.current?.focus({ preventScroll: true });
  }, [armed]);

  useEffect(() => {
    if (!armed || !autoResetMs) return;
    resetTimer.current = setTimeout(() => setArmed(false), autoResetMs);
    return () => clearTimeout(resetTimer.current);
  }, [armed, autoResetMs]);

  if (message !== undefined) {
    if (!armed) {
      return (
        <TapButton
          ref={triggerRef}
          onClick={() => setArmed(true)}
          className={triggerClassName}
          aria-label={ariaLabel}
        >
          {triggerLabel}
        </TapButton>
      );
    }
    return (
      <div className="rise-in rounded-lg border border-border bg-surface-sunken p-4" role="alert">
        <p className="text-sm">{message}</p>
        {evidence ? <p className="mt-1 text-sm text-muted">{evidence}</p> : null}
        {extra ? <div className="mt-3">{extra}</div> : null}
        <div className="mt-3 flex flex-wrap gap-3">
          {Object.entries(confirmFields ?? {}).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <SubmitButton
            pendingLabel={pendingLabel}
            className={confirmClassName ?? triggerClassName}
            formAction={formAction}
            formNoValidate={formAction !== undefined || undefined}
          >
            {confirmLabel}
          </SubmitButton>
          <TapButton
            onClick={() => setArmed(false)}
            className={buttonClass({ variant: "secondary", size })}
          >
            {cancelLabel}
          </TapButton>
        </div>
      </div>
    );
  }

  return (
    <>
      {armed
        ? Object.entries(confirmFields ?? {}).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))
        : null}
      <TapButton
        ref={triggerRef}
        // The arming tap must never fire the form's action.
        type={armed ? "submit" : "button"}
        // React warns about a `formaction` on a plain button.
        formAction={armed ? formAction : undefined}
        formNoValidate={(armed && formAction !== undefined) || undefined}
        disabled={pending}
        aria-busy={pending}
        className={armed ? (confirmClassName ?? triggerClassName) : triggerClassName}
        aria-label={ariaLabel}
        onClick={(event) => {
          if (!armed) {
            event.preventDefault();
            setArmed(true);
          }
        }}
        onBlur={() => setArmed(false)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setArmed(false);
        }}
      >
        {pending ? pendingLabel : armed ? confirmLabel : triggerLabel}
      </TapButton>
    </>
  );
}
