"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { choiceGridClass } from "@/components/ui/choice-grid";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { ChoicePill, FormStatus } from "@/components/ui/form";

export type StaffRoleOption = {
  /** The `STAFF_ROLES` value. */
  value: string;
  label: string;
  checked: boolean;
};

/** One checkbox's field name. */
const inputName = (role: string) => `role_${role}`;

/** The same map back: `role_captain` is the box for `captain`. */
const roleOf = (name: string) => name.slice("role_".length);

/**
 * Reports the moment this row's save has settled — the action ran, the redirect landed, and the
 * props below are the server's answer to it.
 */
function SaveSettled({ onSettled }: { onSettled: () => void }) {
  const { pending } = useFormStatus();
  const wasPending = useRef(false);
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (pending) {
      wasPending.current = true;
      return;
    }
    if (!wasPending.current) return;
    wasPending.current = false;
    onSettled();
  }, [onSettled, pending]);
  return null;
}

/**
 * One teammate's roles, edited in place on their row and **saved when the row closes** — ADR
 * 20260827-the-shops-shelves, slice 9h.
 */
export function StaffRolesDisclosure({
  personId,
  summary,
  legend,
  editLabel,
  options,
  action,
  refusal,
  footer,
}: {
  personId: string;
  /** The current roles as words — what the row reads at rest. */
  summary: string;
  /** Names the checkbox group for a screen reader. */
  legend: string;
  /** The toggle's accessible name; one roster row's roles read like another's. */
  editLabel: string;
  options: readonly StaffRoleOption[];
  action: (formData: FormData) => void;
  /** This row's refusal, already worded. Its presence is what reopens the row. */
  refusal?: string;
  /** The page's answer to the save that just landed, Undo included. */
  footer?: React.ReactNode;
}) {
  const [open, setOpen] = useState(Boolean(refusal));
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const panelId = useId();

  /**
   * What the server rendered: the roles Escape reverts to, what a close
   * measures "did anything change?" against, and — posted as `baseline` — what
   * the action compares with the row's live state before writing, so a close
   * cannot silently revert somebody else's edit to the same person.
   */
  const saved = options
    .filter((option) => option.checked)
    .map((option) => option.value)
    .sort()
    .join(",");

  const checkboxes = useCallback(
    () => [...(formRef.current?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? [])],
    [],
  );

  const closeAndSave = useCallback(() => {
    if (!open) return;
    setOpen(false);
    const selected = checkboxes()
      .filter((box) => box.checked)
      .map((box) => roleOf(box.name))
      .sort()
      .join(",");
    if (selected !== saved) formRef.current?.requestSubmit();
  }, [checkboxes, open, saved]);

  const abort = useCallback(() => {
    if (!open) return;
    for (const box of checkboxes()) {
      box.checked = options.some(
        (option) => inputName(option.value) === box.name && option.checked,
      );
    }
    // The panel is about to be hidden, so anything focused inside it would take focus to nowhere.
    const root = rootRef.current;
    if (root && document.activeElement instanceof Node && root.contains(document.activeElement)) {
      toggleRef.current?.focus();
    }
    setOpen(false);
  }, [checkboxes, open, options]);

  // A refusal that arrives while the row sits shut puts it back on screen with the words beside the
  // boxes.
  const [refusalCount, setRefusalCount] = useState(0);
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!refusal) return;
    setOpen(true);
    setRefusalCount((count) => count + 1);
  }, [refusal]);
  const refusalRef = useRef(refusal);
  refusalRef.current = refusal;
  const onSettled = useCallback(() => {
    if (!refusalRef.current) return;
    setOpen(true);
    setRefusalCount((count) => count + 1);
  }, []);
  // Separate from the two above because focus cannot be moved into a `hidden`
  // panel: this runs on the render that has already opened it.
  const focusedFor = useRef(0);
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!open || refusalCount === focusedFor.current) return;
    focusedFor.current = refusalCount;
    (checkboxes()[0] ?? toggleRef.current)?.focus();
  }, [checkboxes, open, refusalCount]);

  // Read through a ref by the document listener below: `abort` closes over
  // `options`, a fresh array on every render of the page, and a listener
  // re-subscribing on every render is a cost with no reader.
  const abortRef = useRef(abort);
  abortRef.current = abort;

  // A click anywhere else on the page is a close, and therefore a save.
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && rootRef.current?.contains(target)) return;
      closeAndSave();
    };
    // Escape belongs to the open row, not to whatever happens to hold focus: a refusal reopens this
    // panel programmatically, and a click on the panel's own padding blurs to `<body>` — both leave
    // the row open with focus outside it, where a fieldset-scoped handler is unreachable and the
    // next click elsewhere would write the abandoned edit.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") abortRef.current();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [closeAndSave, open]);

  // Escape and focus-leave ride the two elements that own a real role — the
  // toggle and the fieldset — rather than the wrapping <div>: a handler on a
  // static element is a control a screen reader cannot find.
  const onEscape = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    abort();
  };
  // Tabbing past the last checkbox leaves the row, which is a close like any other — the keyboard's
  // version of clicking elsewhere.
  const onFocusLeave = (event: React.FocusEvent) => {
    const next = event.relatedTarget;
    if (!next || rootRef.current?.contains(next)) return;
    closeAndSave();
  };

  return (
    <div ref={rootRef}>
      <button
        ref={toggleRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={editLabel}
        onClick={() => (open ? closeAndSave() : setOpen(true))}
        onKeyDown={onEscape}
        onBlur={onFocusLeave}
        className="-mx-2 flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm text-muted select-none transition-colors hover:bg-surface-sunken hover:text-primary"
      >
        <DisclosureCaret className={open ? "rotate-90" : ""} />
        <span className="hover:underline">{summary}</span>
      </button>
      <form ref={formRef} action={action}>
        <SaveSettled onSettled={onSettled} />
        <input type="hidden" name="personId" value={personId} />
        <input type="hidden" name="baseline" value={saved} />
        <div id={panelId} hidden={!open} className="mt-2 flex flex-col gap-2">
          {/* Keyed on the server's answer so a save the reader did not make in
              these boxes — their own Undo, or a reload after somebody else's
              edit — remounts them. React assigns `defaultChecked` on mount and
              never again, so without the key an uncontrolled box keeps the
              value it was last clicked to and the row shows roles the shop no
              longer holds. A refusal leaves `saved` alone, which is the point:
              the boxes stay as the reader left them, ready to be corrected. */}
          <fieldset
            key={saved}
            onKeyDown={onEscape}
            onBlur={onFocusLeave}
            className={choiceGridClass}
          >
            <legend className="sr-only">{legend}</legend>
            {options.map((option) => (
              <ChoicePill
                key={option.value}
                type="checkbox"
                name={inputName(option.value)}
                defaultChecked={option.checked}
              >
                {option.label}
              </ChoicePill>
            ))}
          </fieldset>
          <FormStatus tone="danger">{refusal}</FormStatus>
        </div>
      </form>
      {footer}
    </div>
  );
}
