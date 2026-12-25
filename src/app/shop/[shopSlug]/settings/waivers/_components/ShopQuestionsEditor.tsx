"use client";

import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { ChoiceRow, controlClass, Field, FieldGrid, textareaClassFor } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { isOneOf } from "@/lib/platform/is-one-of";
import {
  newShopQuestionId,
  promptHealthWord,
  SHOP_CHOICE_OPTION_MAX,
  SHOP_CHOICE_OPTIONS_MAX,
  SHOP_QUESTION_KINDS,
  SHOP_QUESTION_PROMPT_MAX,
  SHOP_QUESTIONS_MAX,
  type ShopQuestion,
  type ShopQuestionKind,
  type ShopQuestionsRefusal,
  shopQuestionProblem,
} from "@/lib/waivers/waiver-questions";

type StaffClientTranslator = ReturnType<typeof useStaffTranslations>;

const KIND_WORDS: Record<ShopQuestionKind, StaffMessageKey> = {
  yes_no: "waiversStaff.questions.kind.yesNo",
  text: "waiversStaff.questions.kind.text",
  number: "waiversStaff.questions.kind.number",
  date: "waiversStaff.questions.kind.date",
  choice: "waiversStaff.questions.kind.choice",
};

/** What is wrong with one question, and whether it belongs under the options or the prompt. */
function problemText(
  problem: ShopQuestionsRefusal,
  t: StaffClientTranslator,
): { text: string; onOptions: boolean } {
  switch (problem) {
    case "prompt_empty":
      return { text: t("waiversStaff.questions.problem.promptEmpty"), onOptions: false };
    case "prompt_too_long":
      return {
        text: t("waiversStaff.questions.problem.promptTooLong", { max: SHOP_QUESTION_PROMPT_MAX }),
        onOptions: false,
      };
    case "option_too_long":
      return {
        text: t("waiversStaff.questions.problem.optionTooLong", { max: SHOP_CHOICE_OPTION_MAX }),
        onOptions: true,
      };
    case "duplicate_option":
      return { text: t("waiversStaff.questions.problem.duplicateOption"), onOptions: true };
    case "control_character":
      return { text: t("waiversStaff.questions.problem.controlCharacter"), onOptions: false };
    case "bad_id":
    case "bad_kind":
    case "duplicate_id":
    case "malformed":
    case "option_empty":
    case "options_count":
    case "too_many":
      return { text: t("waiversStaff.questions.problem.optionsCount"), onOptions: true };
  }
}

/** One row as the editor holds it: the options as typed, one per line. */
type DraftQuestion = {
  id: string;
  kind: ShopQuestionKind;
  prompt: string;
  required: boolean;
  optionsText: string;
};

function optionLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

/** The rows as the list `parseShopQuestions` reads. */
function asQuestions(rows: readonly DraftQuestion[]): ShopQuestion[] {
  return rows.map(
    (row): ShopQuestion => ({
      id: row.id,
      kind: row.kind,
      prompt: row.prompt,
      required: row.required,
      ...(row.kind === "choice" ? { options: optionLines(row.optionsText) } : {}),
    }),
  );
}

/**
 * The health word a question names, in its prompt or in any of a choice's options: a list of
 * "Asthma / Heart condition / None" under "Anything we should know?" is the same buried disclosure.
 */
function questionHealthWord(row: DraftQuestion, words: readonly string[]): string | null {
  const texts = [row.prompt, ...(row.kind === "choice" ? optionLines(row.optionsText) : [])];
  for (const text of texts) {
    const word = promptHealthWord(text, words);
    if (word) return word;
  }
  return null;
}

/**
 * A control that tells the browser it is invalid, so the form's own gate stops Publish before
 * anything is lost.
 */
function validity(message: string) {
  return (control: HTMLInputElement | HTMLTextAreaElement | null) =>
    control?.setCustomValidity(message);
}

/**
 * **"Your questions"** (glossary *Shop question*): the shop's own questions,
 * under the release text and published with it by the one Publish. Add, move
 * up or down, Delete; the list is part of the version, so a deleted question
 * stays on every record already signed with it.
 *
 * Words are never refused here or on the server. A prompt that names a health
 * word gets one quiet warning beside it, because health questions belong to
 * the standard questionnaire, which refers a diver to a doctor, and an answer
 * here is never checked (dive-domain review, point 2). Everything this posts
 * is re-validated by `saveWaiverAction` through `parseShopQuestions`.
 */
export function ShopQuestionsEditor({
  initialQuestions,
  healthWords,
  refusedNumber,
  onChange,
}: {
  initialQuestions: readonly ShopQuestion[];
  healthWords: readonly string[];
  /** The question (1-based) a refused publish named: its problem shows at once. */
  refusedNumber?: number;
  /** The list as it stands after each edit, for the publish choice's wording. */
  onChange?: (questions: ShopQuestion[]) => void;
}) {
  const t = useStaffTranslations();
  const [rows, setRows] = useState<DraftQuestion[]>(() =>
    initialQuestions.map((question) => ({
      id: question.id,
      kind: question.kind,
      prompt: question.prompt,
      required: question.required,
      optionsText: (question.options ?? []).join("\n"),
    })),
  );

  // A problem shows once its question has been edited or a publish was tried:
  // a fresh, empty question is not yet a mistake.
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => {
    const refused = refusedNumber === undefined ? undefined : initialQuestions[refusedNumber - 1];
    return new Set(refused ? [refused.id] : []);
  });
  const touch = (id: string) =>
    setTouched((current) => (current.has(id) ? current : new Set(current).add(id)));

  const questions = asQuestions(rows);
  const serialised = JSON.stringify(questions);
  function change(next: DraftQuestion[]) {
    setRows(next);
    onChange?.(asQuestions(next));
  }

  function update(id: string, patch: Partial<DraftQuestion>) {
    touch(id);
    change(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }

  function move(index: number, by: -1 | 1) {
    const target = index + by;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const [row] = next.splice(index, 1);
    if (row) next.splice(target, 0, row);
    change(next);
  }

  function add() {
    if (rows.length >= SHOP_QUESTIONS_MAX) return;
    change([
      ...rows,
      { id: newShopQuestionId(), kind: "yes_no", prompt: "", required: false, optionsText: "" },
    ]);
  }

  return (
    <section aria-labelledby="shop-questions-heading" className="flex flex-col gap-4">
      <div>
        <h3 id="shop-questions-heading" className="text-base font-semibold">
          {t("waiversStaff.questions.heading")}
        </h3>
        <p className="mt-1 text-sm text-muted">{t("waiversStaff.questions.intro")}</p>
        <p className="mt-1 text-sm text-muted">{t("waiversStaff.questions.alreadyAsked")}</p>
        <p className="mt-1 text-sm text-muted">{t("waiversStaff.questions.optionalAdvice")}</p>
      </div>
      <input type="hidden" name="questions" value={serialised} />
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t("waiversStaff.questions.empty")}</p>
      ) : null}
      <ol className="flex flex-col gap-4">
        {rows.map((row, index) => (
          <QuestionRow
            key={row.id}
            row={row}
            index={index}
            last={index === rows.length - 1}
            healthWord={questionHealthWord(row, healthWords)}
            problem={shopQuestionProblem({
              kind: row.kind,
              prompt: row.prompt,
              options: row.kind === "choice" ? optionLines(row.optionsText) : undefined,
            })}
            showProblem={touched.has(row.id)}
            onUpdate={(patch) => update(row.id, patch)}
            onInvalid={() => touch(row.id)}
            onMove={(by) => move(index, by)}
            onDelete={() => change(rows.filter((item) => item.id !== row.id))}
          />
        ))}
      </ol>
      <div>
        <button
          type="button"
          onClick={add}
          disabled={rows.length >= SHOP_QUESTIONS_MAX}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("waiversStaff.questions.add")}
        </button>
        {rows.length >= SHOP_QUESTIONS_MAX ? (
          <p className="mt-2 text-sm text-muted">
            {t("waiversStaff.questions.full", { max: SHOP_QUESTIONS_MAX })}
          </p>
        ) : null}
      </div>
    </section>
  );
}

function QuestionRow({
  row,
  index,
  last,
  healthWord,
  problem,
  showProblem,
  onUpdate,
  onInvalid,
  onMove,
  onDelete,
}: {
  row: DraftQuestion;
  index: number;
  last: boolean;
  healthWord: string | null;
  problem: ShopQuestionsRefusal | null;
  showProblem: boolean;
  onUpdate: (patch: Partial<DraftQuestion>) => void;
  onInvalid: () => void;
  onMove: (by: -1 | 1) => void;
  onDelete: () => void;
}) {
  const t = useStaffTranslations();
  const named = problem ? problemText(problem, t) : null;
  const promptMessage = named && !named.onOptions ? named.text : "";
  const optionsMessage = named?.onOptions ? named.text : "";
  return (
    <li
      data-shop-question={row.id}
      aria-label={t("waiversStaff.questions.questionLabel", { number: String(index + 1) })}
      className="rounded-lg border border-border p-4"
    >
      <FieldGrid columns={1} className="gap-y-4">
        <Field
          label={t("waiversStaff.questions.promptLabel")}
          error={showProblem && promptMessage ? promptMessage : undefined}
          description={
            healthWord ? (
              <span className="text-warning-strong" data-health-warning="">
                {t("waiversStaff.questions.healthWarning")}
              </span>
            ) : undefined
          }
        >
          <input
            ref={validity(promptMessage)}
            required
            maxLength={SHOP_QUESTION_PROMPT_MAX}
            value={row.prompt}
            onChange={(event) => onUpdate({ prompt: event.target.value })}
            onInvalid={onInvalid}
            className={controlClass}
          />
        </Field>
        <Field label={t("waiversStaff.questions.kindLabel")}>
          <Select
            value={row.kind}
            onChange={(event) => {
              const kind = event.target.value;
              if (isOneOf(SHOP_QUESTION_KINDS, kind)) onUpdate({ kind });
            }}
            className={controlClass}
          >
            {SHOP_QUESTION_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(KIND_WORDS[kind])}
              </option>
            ))}
          </Select>
        </Field>
        {row.kind === "choice" ? (
          <Field
            label={t("waiversStaff.questions.optionsLabel")}
            description={t("waiversStaff.questions.optionsHint")}
            error={showProblem && optionsMessage ? optionsMessage : undefined}
          >
            <textarea
              ref={validity(optionsMessage)}
              required
              rows={4}
              value={row.optionsText}
              onChange={(event) => onUpdate({ optionsText: event.target.value })}
              onInvalid={onInvalid}
              maxLength={(SHOP_CHOICE_OPTION_MAX + 1) * SHOP_CHOICE_OPTIONS_MAX}
              className={textareaClassFor(4)}
            />
          </Field>
        ) : null}
      </FieldGrid>
      <ChoiceRow
        type="checkbox"
        checked={row.required}
        onChange={(event) => onUpdate({ required: event.target.checked })}
        className="mt-3 text-sm"
      >
        {t("waiversStaff.questions.requiredLabel")}
      </ChoiceRow>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onMove(-1)}
          disabled={index === 0}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("waiversStaff.questions.moveUp")}
        </button>
        <button
          type="button"
          onClick={() => onMove(1)}
          disabled={last}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("waiversStaff.questions.moveDown")}
        </button>
        <button
          type="button"
          onClick={onDelete}
          className={buttonClass({ variant: "danger-ghost", size: "sm" })}
        >
          {t("waiversStaff.questions.delete")}
        </button>
      </div>
    </li>
  );
}
