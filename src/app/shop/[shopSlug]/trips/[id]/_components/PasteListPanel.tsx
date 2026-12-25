"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import {
  controlClass,
  Field,
  FieldActions,
  FormStatus,
  textareaClassFor,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import type { SeatDiverRefusal } from "@/features/bookings/seat-diver";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { PasteListState } from "../paste-list-actions";

/** The words a refused seat shows, by what refused it. */
type PasteRefusalWord = "full" | "already" | "cards" | "course" | "busy" | "unavailable";

/** Every refusal a seat can come back with, as the short word its row shows. */
const REFUSAL_WORD: Record<SeatDiverRefusal | "busy", PasteRefusalWord> = {
  trip_full: "full",
  divers_full: "full",
  date_request_party_full: "full",
  already_booked: "already",
  trip_prerequisite: "cards",
  course_unstaffed: "course",
  course_prerequisite: "course",
  course_ratio_full: "course",
  course_min_age: "course",
  busy: "busy",
  trip_unavailable: "unavailable",
  participant_type_unavailable: "unavailable",
  person_not_found: "unavailable",
  date_request_offer_unavailable: "unavailable",
  date_request_departure_conflict: "unavailable",
  unavailable: "unavailable",
};

/** The page's address with the add band closed (`?add=1` off), the guest list refetched. */
export function withoutAddBand(href: string): string {
  const url = new URL(href);
  url.searchParams.delete("add");
  url.hash = "";
  return `${url.pathname}${url.search}`;
}

type Action = (state: PasteListState | undefined, formData: FormData) => Promise<PasteListState>;

/**
 * **Paste a list** on the departure's add band: paste rows (or choose a CSV file, which fills the
 * box), read them into a preview, settle who is on file, then add everybody.
 */
export function PasteListPanel({
  action,
  choiceField,
  maxRows,
}: {
  action: Action;
  /** The field each person's choice posts under, once per person in list order. */
  choiceField: string;
  maxRows: number;
}) {
  const [round, setRound] = useState(0);
  return (
    <PasteListRound
      key={round}
      action={action}
      choiceField={choiceField}
      maxRows={maxRows}
      restart={() => setRound((value) => value + 1)}
    />
  );
}

function PasteListRound({
  action,
  choiceField,
  maxRows,
  restart,
}: {
  action: Action;
  choiceField: string;
  maxRows: number;
  restart: () => void;
}) {
  const router = useRouter();
  const [state, formAction] = useActionState(action, undefined);
  const [text, setText] = useState("");
  const [fileFailed, setFileFailed] = useState(false);
  const t = useStaffTranslations();

  if (state?.step === "seated") {
    return (
      <SeatedResult
        outcomes={state.outcomes}
        onDone={() => {
          restart();
          router.replace(withoutAddBand(window.location.href), { scroll: false });
        }}
      />
    );
  }

  if (state?.step === "preview") {
    return (
      <PreviewForm
        preview={state}
        formAction={formAction}
        choiceField={choiceField}
        restart={restart}
      />
    );
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      setText(await file.text());
      setFileFailed(false);
    } catch {
      setFileFailed(true);
    }
  }

  return (
    <form action={formAction} className="flex flex-col gap-4" data-testid="paste-list-form">
      <FormStatus tone="danger">
        {fileFailed
          ? t("trips.pasteList.fileUnreadable")
          : state?.step === "refused"
            ? state.reason === "too_many_rows"
              ? t("trips.pasteList.refused.too_many_rows", { limit: maxRows })
              : t(`trips.pasteList.refused.${state.reason}`)
            : undefined}
      </FormStatus>
      <input type="hidden" name="step" value="read" />
      <Field
        label={t("trips.pasteList.listLabel")}
        description={t("trips.pasteList.listDescription")}
      >
        <textarea
          name="list"
          required
          rows={6}
          value={text}
          onChange={(event) => setText(event.target.value)}
          className={textareaClassFor(6)}
          spellCheck={false}
        />
      </Field>
      <FieldActions>
        <SubmitButton pendingLabel={t("trips.pasteList.reading")} className={buttonClass()}>
          {t("trips.pasteList.read")}
        </SubmitButton>
        <label className={buttonClass({ variant: "secondary", className: "cursor-pointer" })}>
          {t("trips.pasteList.chooseFile")}
          <input
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values"
            className="sr-only"
            onChange={(event) => onFile(event.target.files?.[0])}
          />
        </label>
      </FieldActions>
    </form>
  );
}

function SeatedResult({
  outcomes,
  onDone,
}: {
  outcomes: Extract<PasteListState, { step: "seated" }>["outcomes"];
  onDone: () => void;
}) {
  const t = useStaffTranslations();
  const seated = outcomes.filter((outcome) => outcome.ok);
  const refused = outcomes.filter((outcome) => !outcome.ok);
  return (
    <div className="flex flex-col gap-4" data-testid="paste-list-result">
      <p className="font-semibold">{t("trips.pasteList.added", { count: seated.length })}</p>
      {seated.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {seated.map((outcome) => (
            <li key={outcome.row}>
              <span className="font-medium">{outcome.fullName}</span>
              <span className="text-muted">
                {" · "}
                {outcome.held
                  ? t("trips.pasteList.held")
                  : outcome.reached.length > 0
                    ? outcome.reached
                        .map((channel) => t(`trips.pasteList.reached.${channel}`))
                        .join(", ")
                    : t("trips.pasteList.nothingSent")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {refused.length > 0 ? (
        <>
          <p className="font-semibold">
            {t("trips.pasteList.notAdded", { count: refused.length })}
          </p>
          <ul className="flex flex-col gap-1 text-sm" data-testid="paste-list-refused">
            {refused.map((outcome) => (
              <li key={outcome.row}>
                <span className="font-medium">{outcome.fullName}</span>
                <span className="text-muted">
                  {" · "}
                  {outcome.ok ? null : t(`trips.pasteList.refusal.${REFUSAL_WORD[outcome.reason]}`)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <FieldActions>
        <TapButton className={buttonClass({ variant: "secondary" })} onClick={onDone}>
          {t("trips.pasteList.done")}
        </TapButton>
      </FieldActions>
    </div>
  );
}

type ListPreview = Extract<PasteListState, { step: "preview" }>;

function PreviewForm({
  preview,
  formAction,
  choiceField,
  restart,
}: {
  preview: ListPreview;
  formAction: (formData: FormData) => void;
  choiceField: string;
  restart: () => void;
}) {
  const t = useStaffTranslations();
  return (
    <form action={formAction} className="flex flex-col gap-4" data-testid="paste-list-preview">
      <input type="hidden" name="step" value="seat" />
      <input type="hidden" name="list" value={preview.text} />
      <div className="text-sm">
        <p className="font-semibold">
          {t("trips.pasteList.toAdd", { count: preview.rows.length })}
        </p>
        {preview.skipped.length > 0 ? (
          <>
            <p className="text-muted">
              {t("trips.pasteList.skipped", { count: preview.skipped.length })}
            </p>
            <ul className="text-muted" data-testid="paste-list-skipped">
              {preview.skipped.map((skip) => (
                <li key={skip.row} className="break-words">
                  {skip.text}
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {preview.duplicates > 0 ? (
          <p className="text-muted">
            {t("trips.pasteList.duplicates", { count: preview.duplicates })}
          </p>
        ) : null}
      </div>
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
        {preview.rows.map((row) => (
          <PreviewRow key={`${row.row}-${row.fullName}`} row={row} choiceField={choiceField} />
        ))}
      </ul>
      <p className="text-sm text-muted">{t("trips.pasteList.linksGo")}</p>
      <FieldActions>
        <SubmitButton pendingLabel={t("words.busy.adding")} className={buttonClass()}>
          {t("trips.pasteList.seat", { count: preview.rows.length })}
        </SubmitButton>
        <TapButton className={buttonClass({ variant: "secondary" })} onClick={restart}>
          {t("trips.pasteList.startOver")}
        </TapButton>
      </FieldActions>
    </form>
  );
}

function PreviewRow({
  row,
  choiceField,
}: {
  row: ListPreview["rows"][number];
  choiceField: string;
}) {
  const t = useStaffTranslations();
  return (
    <li className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <p className="font-medium break-words">{row.fullName}</p>
        {row.email || row.phone ? (
          <p className="text-sm text-muted break-words">
            {[row.email, row.phone].filter(Boolean).join(" · ")}
          </p>
        ) : null}
        {row.dropped.includes("email") ? (
          <p className="text-sm text-muted">{t("trips.pasteList.droppedEmail")}</p>
        ) : null}
        {row.dropped.includes("phone") ? (
          <p className="text-sm text-muted">{t("trips.pasteList.droppedPhone")}</p>
        ) : null}
      </div>
      {row.candidates.length > 0 ? (
        <Select
          name={choiceField}
          defaultValue={row.choice}
          aria-label={t("trips.pasteList.whoLabel", { name: row.fullName })}
          className={`${controlClass} sm:max-w-xs`}
        >
          <option value="new">{t("trips.pasteList.newPerson")}</option>
          {row.candidates.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.email || candidate.phone
                ? t("trips.pasteList.onFileWith", {
                    name: candidate.fullName,
                    contact: candidate.email ?? candidate.phone ?? "",
                  })
                : t("trips.pasteList.onFile", { name: candidate.fullName })}
            </option>
          ))}
        </Select>
      ) : (
        <>
          <input type="hidden" name={choiceField} value="new" />
          <p className="text-sm text-muted">{t("trips.pasteList.newPerson")}</p>
        </>
      )}
    </li>
  );
}
