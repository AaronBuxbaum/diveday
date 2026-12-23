"use client";

import {
  createContext,
  useActionState,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type HelpRequestActionResult, helpRequestAction } from "@/app/shop/[shopSlug]/actions";
import { SubmitButton } from "@/components/SubmitButton";
import { ErrorToast } from "@/components/Toast";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { controlClass } from "@/components/ui/form";
import { LedgerRow, type LedgerRowKindTone } from "@/components/ui/ledger";

export type HelpRequestCopy = {
  // copy-type-ok: there when the rule was set
  complete: string;
  // copy-type-ok: there when the rule was set
  confirm: string;
  // copy-type-ok: there when the rule was set
  cancel: string;
  // copy-type-ok: there when the rule was set
  selector: string;
  // copy-type-ok: there when the rule was set
  speakFirst: string;
  // copy-type-ok: there when the rule was set
  saving: string;
  // copy-type-ok: there when the rule was set
  assigned: string;
  // copy-type-ok: there when the rule was set
  completed: string;
  // copy-type-ok: there when the rule was set
  undone: string;
  // copy-type-ok: there when the rule was set
  reopened: string;
  // copy-type-ok: there when the rule was set
  stale: string;
  // copy-type-ok: there when the rule was set
  invalidHelper: string;
  // copy-type-ok: there when the rule was set
  failed: string;
  // copy-type-ok: there when the rule was set
  undoRefused: string;
  // copy-type-ok: there when the rule was set
  undo: string;
  // copy-type-ok: there when the rule was set
  undoPending: string;
  // copy-type-ok: there when the rule was set
  dismiss: string;
};

type HelpRequestContextValue = {
  result: HelpRequestActionResult | null;
  run: (formData: FormData) => void;
  copy: HelpRequestCopy;
};

const HelpRequestContext = createContext<HelpRequestContextValue | null>(null);

/** Keep outcomes above the active list so completion can leave it and still offer Undo. */
export function HelpRequestProvider({
  children,
  copy,
}: {
  children: React.ReactNode;
  copy: HelpRequestCopy;
}) {
  const [result, run] = useActionState(helpRequestAction, null);
  const completed = result?.ok && result.effect === "completed" ? result : null;
  // A handled request has no row on Today, so a refused undo is said here, where its toast was.
  const refusedUndo =
    result && !result.ok && result.intent === "undo"
      ? result.reason === "stale"
        ? copy.undoRefused
        : copy.failed
      : null;
  return (
    <HelpRequestContext.Provider value={{ result, run, copy }}>
      {refusedUndo ? <ErrorToast message={refusedUndo} /> : null}
      {completed ? (
        <UndoToast
          message={copy.completed}
          action={run}
          fields={{
            requestId: completed.requestId,
            helperPersonId: completed.helperPersonId,
            intent: "undo",
            expectedRevision: String(completed.revision),
          }}
          pendingLabel={copy.undoPending}
          undoLabel={copy.undo}
          dismissLabel={copy.dismiss}
        />
      ) : null}
      {children}
    </HelpRequestContext.Provider>
  );
}

function useHelpRequest() {
  const value = useContext(HelpRequestContext);
  if (!value) throw new Error("Help request control rendered outside its provider");
  return value;
}

export type HelpRequestRowFace = {
  leading: React.ReactNode;
  kind: string;
  tone: LedgerRowKindTone;
  sentence: React.ReactNode;
  closed: boolean;
};

// length-ok: over the limit when the rule was set
export function HelpRequestControl({
  requestId,
  revision,
  status,
  helperPersonId,
  helperPersonName,
  label,
  crew,
  meetingLine,
  row,
}: {
  requestId: string;
  revision: number;
  status: "requested" | "acknowledged";
  helperPersonId: string | null;
  helperPersonName: string | null;
  /** The row's own action label (`helpRequestActionText`): Arrange help, or Change helper. */
  label: string;
  crew: readonly { personId: string; fullName: string }[];
  /** Where the departure meets, already a whole bundle sentence. */
  meetingLine: string | null;
  row?: HelpRequestRowFace;
}) {
  const { result, run, copy } = useHelpRequest();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLSelectElement>(null);
  const editorId = useId();
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (open) picker.current?.focus({ preventScroll: true });
  }, [open]);
  const closeEditor = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const assigned = Boolean(helperPersonId && helperPersonName);
  // The picker starts on the saved helper only while they are still on the crew list.
  const preselected =
    assigned && crew.some((member) => member.personId === helperPersonId)
      ? (helperPersonId ?? "")
      : "";
  const ownResult = result?.requestId === requestId ? result : null;
  // effect-ok: over the limit when the rule was set
  useEffect(() => {
    if (ownResult?.ok && ownResult.effect === "assigned") {
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }
  }, [ownResult]);
  const success = ownResult?.ok
    ? ownResult.effect === "assigned"
      ? copy.assigned
      : ownResult.effect === "undone"
        ? copy.undone
        : ownResult.effect === "reopened"
          ? copy.reopened
          : null
    : null;
  // A refused undo is the provider's to say (`HelpRequestProvider`).
  const error =
    ownResult && !ownResult.ok && ownResult.intent !== "undo"
      ? ownResult.reason === "helper"
        ? copy.invalidHelper
        : ownResult.reason === "stale"
          ? copy.stale
          : copy.failed
      : null;

  const actions = (
    <>
      {status === "acknowledged" && assigned ? (
        <div className="flex flex-wrap gap-2">
          <button
            ref={trigger}
            type="button"
            aria-expanded={open}
            aria-controls={open ? editorId : undefined}
            onClick={() => setOpen((current) => !current)}
            className={buttonClass({
              variant: "secondary",
              size: "sm",
              className: "shrink-0",
            })}
          >
            {open ? copy.cancel : label}
          </button>
          <form action={run}>
            <input type="hidden" name="requestId" value={requestId} />
            <input type="hidden" name="expectedRevision" value={revision} />
            <input type="hidden" name="helperPersonId" value={helperPersonId ?? ""} />
            <input type="hidden" name="intent" value="complete" />
            <SubmitButton
              pendingLabel={copy.saving}
              className={buttonClass({
                variant: "secondary",
                size: "sm",
                className: "shrink-0",
              })}
            >
              {copy.complete}
            </SubmitButton>
          </form>
        </div>
      ) : (
        <button
          ref={trigger}
          type="button"
          aria-expanded={open}
          aria-controls={open ? editorId : undefined}
          onClick={() => setOpen((current) => !current)}
          className={buttonClass({
            variant: "secondary",
            size: "sm",
            className: "shrink-0",
          })}
        >
          {open ? copy.cancel : label}
        </button>
      )}
    </>
  );
  const editorAndOutcome = (
    <>
      {open ? (
        <form
          id={editorId}
          action={run}
          onReset={(event) => event.preventDefault()}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              closeEditor();
            }
          }}
          className="w-full space-y-3 rounded-inset border border-border bg-surface-sunken p-3 sm:max-w-lg"
        >
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="expectedRevision" value={revision} />
          <input type="hidden" name="expectedStatus" value={status} />
          <input type="hidden" name="intent" value="assign" />
          <label className="block text-sm font-medium sm:max-w-sm">
            <span className="mb-1 block">{copy.selector}</span>
            <select
              ref={picker}
              name="helperPersonId"
              required
              defaultValue={preselected}
              className={controlClass}
            >
              <option value="" disabled>
                {copy.selector}
              </option>
              {crew.map((member) => (
                <option key={member.personId} value={member.personId}>
                  {member.fullName}
                </option>
              ))}
            </select>
          </label>
          <p className="text-sm text-muted">{copy.speakFirst}</p>
          {meetingLine ? <p className="text-sm text-muted">{meetingLine}</p> : null}
          <div className="flex flex-wrap gap-2">
            <SubmitButton
              pendingLabel={copy.saving}
              disabled={crew.length === 0}
              className={buttonClass({ variant: "primary", size: "sm" })}
            >
              {copy.confirm}
            </SubmitButton>
          </div>
        </form>
      ) : null}
      {success ? (
        <p role="status" className="text-sm font-medium text-success-strong">
          {success}
        </p>
      ) : null}
      {error ? <ErrorToast message={error} /> : null}{" "}
    </>
  );
  return row ? (
    <LedgerRow
      stacked
      leading={row.leading}
      kind={{ word: row.kind, tone: row.tone }}
      trailing={actions}
      below={open || success || error ? editorAndOutcome : undefined}
      closed={row.closed}
    >
      {row.sentence}
    </LedgerRow>
  ) : (
    <div className="flex flex-col items-start gap-2">
      {actions}
      {editorAndOutcome}
    </div>
  );
}

export type HandledHelpRow = {
  requestId: string;
  revision: number;
  helperPersonId: string;
  /** The whole sentence about the request, already in words. */
  line: string;
  reopenLabel: string;
  reopenAriaLabel: string;
};

/** Handled requests stay reachable after the undo toast is gone. */
export function HandledHelpRequests({
  summary,
  rows,
}: {
  summary: string;
  rows: readonly HandledHelpRow[];
}) {
  const { run, copy } = useHelpRequest();
  if (rows.length === 0) return null;
  return (
    <details className="rounded-inset border border-border bg-surface-sunken px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">{summary}</summary>
      <ul className="mt-2 space-y-2">
        {rows.map((row) => (
          <li key={row.requestId} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm text-muted">{row.line}</span>
            <form action={run}>
              <input type="hidden" name="requestId" value={row.requestId} />
              <input type="hidden" name="expectedRevision" value={row.revision} />
              <input type="hidden" name="helperPersonId" value={row.helperPersonId} />
              <input type="hidden" name="intent" value="undo" />
              <SubmitButton
                pendingLabel={copy.saving}
                ariaLabel={row.reopenAriaLabel}
                className={buttonClass({
                  variant: "secondary",
                  size: "sm",
                  className: "shrink-0",
                })}
              >
                {row.reopenLabel}
              </SubmitButton>
            </form>
          </li>
        ))}
      </ul>
    </details>
  );
}
