"use client";

import { createContext, useActionState, useContext, useId, useRef, useState } from "react";
import { type HelpRequestActionResult, helpRequestAction } from "@/app/shop/[shopSlug]/actions";
import { SubmitButton } from "@/components/SubmitButton";
import { ErrorToast } from "@/components/Toast";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { controlClass } from "@/components/ui/form";
import { LedgerRow, type LedgerRowKindTone } from "@/components/ui/ledger";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useFocusWhen } from "@/components/use-focus-when";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";

type HelpRequestContextValue = {
  result: HelpRequestActionResult | null;
  run: (formData: FormData) => void;
};

const HelpRequestContext = createContext<HelpRequestContextValue | null>(null);

/** Keep outcomes above the active list so completion can leave it and still offer Undo. */
export function HelpRequestProvider({ children }: { children: React.ReactNode }) {
  const t = useStaffTranslations();
  const [result, run] = useActionState(helpRequestAction, null);
  const completed = result?.ok && result.effect === "completed" ? result : null;
  // A handled request has no row on Today, so a refused undo is said here, where its toast was.
  const refusedUndo =
    result && !result.ok && result.intent === "undo"
      ? result.reason === "stale"
        ? t("today.helpRequest.undoRefused")
        : t("today.helpRequest.failed")
      : null;
  return (
    <HelpRequestContext.Provider value={{ result, run }}>
      {refusedUndo ? <ErrorToast message={refusedUndo} /> : null}
      {completed ? (
        <UndoToast
          message={t("today.helpRequest.completed")}
          action={run}
          fields={{
            requestId: completed.requestId,
            helperPersonId: completed.helperPersonId,
            intent: "undo",
            expectedRevision: String(completed.revision),
          }}
          pendingLabel={t("words.busy.restoring")}
          undoLabel={t("today.helpRequest.undo")}
          dismissLabel={t("today.helpRequest.dismiss")}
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

function outcomeKeys(result: HelpRequestActionResult | null): {
  success: StaffMessageKey | null;
  error: StaffMessageKey | null;
} {
  if (!result) return { success: null, error: null };
  if (result.ok) {
    return {
      success: result.effect === "completed" ? null : `today.helpRequest.${result.effect}`,
      error: null,
    };
  }
  if (result.intent === "undo") return { success: null, error: null };
  return {
    success: null,
    error:
      result.reason === "helper"
        ? "today.helpRequest.invalidHelper"
        : result.reason === "stale"
          ? "today.helpRequest.stale"
          : "today.helpRequest.failed",
  };
}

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
  const { result, run } = useHelpRequest();
  const t = useStaffTranslations();
  const trigger = useRef<HTMLButtonElement>(null);
  const editorId = useId();
  const ownResult = result?.requestId === requestId ? result : null;
  const saved = ownResult?.ok && ownResult.effect === "assigned" ? ownResult : null;
  const [open, setOpen] = useState(false);
  // Folds once per saved helper: another request's answer clears `saved`, and must move nothing.
  const [foldedFor, setFoldedFor] = useState(saved);
  if (saved && saved !== foldedFor) {
    setFoldedFor(saved);
    setOpen(false);
  }
  useFocusWhen(trigger, saved);
  const closeEditor = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const assigned = Boolean(helperPersonId && helperPersonName);
  const { success, error } = outcomeKeys(ownResult);

  const openButton = (
    <TapButton
      ref={trigger}
      aria-expanded={open}
      aria-controls={open ? editorId : undefined}
      onClick={() => setOpen(!open)}
      className={buttonClass({ variant: "secondary", size: "sm", className: "shrink-0" })}
    >
      {open ? t("today.helpRequest.cancel") : label}
    </TapButton>
  );
  const actions =
    status === "acknowledged" && assigned ? (
      <div className="flex flex-wrap gap-2">
        {openButton}
        <form action={run}>
          <input type="hidden" name="requestId" value={requestId} />
          <input type="hidden" name="expectedRevision" value={revision} />
          <input type="hidden" name="helperPersonId" value={helperPersonId ?? ""} />
          <input type="hidden" name="intent" value="complete" />
          <SubmitButton
            pendingLabel={t("words.busy.saving")}
            className={buttonClass({ variant: "secondary", size: "sm", className: "shrink-0" })}
          >
            {t("today.helpRequest.markHandled")}
          </SubmitButton>
        </form>
      </div>
    ) : (
      openButton
    );
  const editorAndOutcome = (
    <>
      {open ? (
        <HelperEditor
          id={editorId}
          request={{ requestId, revision, status }}
          crew={crew}
          savedHelperId={assigned ? helperPersonId : null}
          meetingLine={meetingLine}
          onClose={closeEditor}
        />
      ) : null}
      {success ? (
        <p role="status" className="text-sm font-medium text-success-strong">
          {t(success)}
        </p>
      ) : null}
      {error ? <ErrorToast message={t(error)} /> : null}{" "}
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

function HelperEditor({
  id,
  request,
  crew,
  savedHelperId,
  meetingLine,
  onClose,
}: {
  id: string;
  request: { requestId: string; revision: number; status: "requested" | "acknowledged" };
  crew: readonly { personId: string; fullName: string }[];
  savedHelperId: string | null;
  meetingLine: string | null;
  onClose: () => void;
}) {
  const { run } = useHelpRequest();
  const t = useStaffTranslations();
  const picker = useRef<HTMLSelectElement>(null);
  const crewId = useId();
  useFocusWhen(picker, true);
  // The picker starts on the saved helper only while they are still on the crew list.
  const preselected = crew.some((member) => member.personId === savedHelperId)
    ? (savedHelperId ?? "")
    : "";
  return (
    <form
      id={id}
      action={run}
      onReset={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
      className="w-full space-y-3 rounded-inset border border-border bg-surface-sunken p-3 sm:max-w-lg"
    >
      <input type="hidden" name="requestId" value={request.requestId} />
      <input type="hidden" name="expectedRevision" value={request.revision} />
      <input type="hidden" name="expectedStatus" value={request.status} />
      <input type="hidden" name="intent" value="assign" />
      <label htmlFor={crewId} className="block text-sm font-medium sm:max-w-sm">
        <span className="mb-1 block">{t("today.helpRequest.crewSelector")}</span>
        <Select
          id={crewId}
          ref={picker}
          name="helperPersonId"
          required
          defaultValue={preselected}
          className={controlClass}
        >
          <option value="" disabled>
            {t("today.helpRequest.crewSelector")}
          </option>
          {crew.map((member) => (
            <option key={member.personId} value={member.personId}>
              {member.fullName}
            </option>
          ))}
        </Select>
      </label>
      <p className="text-sm text-muted">{t("today.helpRequest.speakFirst")}</p>
      {meetingLine ? <p className="text-sm text-muted">{meetingLine}</p> : null}
      <div className="flex flex-wrap gap-2">
        <SubmitButton
          pendingLabel={t("words.busy.saving")}
          disabled={crew.length === 0}
          className={buttonClass({ variant: "primary", size: "sm" })}
        >
          {t("today.helpRequest.confirmHelper")}
        </SubmitButton>
      </div>
    </form>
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
  const { run } = useHelpRequest();
  const t = useStaffTranslations();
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
                pendingLabel={t("words.busy.saving")}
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
