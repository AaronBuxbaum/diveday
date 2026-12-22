"use client";

import { AssistFillButton } from "@/components/assists/AssistFillButton";
import { Field, textareaClassFor } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { translationSourceId } from "@/lib/ai/assists/shop-translate";
import { spanishFromName, spanishTextName } from "../spanish-box-names";

/**
 * **The Spanish of one of the shop's own fields, as a field of the editor's one form**.
 * `TranslationEditor` is the same box with a form and a Save of its own; inside an editor whose one
 * Save writes everything, the box is a field and the editor's action saves it (`spanish-boxes.ts`).
 */
export function SpanishBoxField({
  boxId,
  field,
  defaultValue,
  translatedFrom,
  stale,
  maxLength,
  draft,
  label,
}: {
  /** The textarea's id; the draft fills it, and its source field, by id. */
  boxId: string;
  /** The translatable field this box holds the Spanish of. */
  field: string;
  defaultValue: string;
  translatedFrom: string;
  stale: boolean;
  maxLength: number;
  /** Absent while assists are dark: the box still takes typed Spanish. */
  draft: (() => Promise<Record<string, string> | null>) | undefined;
  label?: string;
}) {
  const t = useStaffTranslations();
  const fromId = translationSourceId(boxId);
  return (
    <div className="flex flex-col gap-2">
      <input
        id={fromId}
        name={spanishFromName(field)}
        type="text"
        hidden
        aria-hidden="true"
        tabIndex={-1}
        defaultValue={translatedFrom}
      />
      <Field
        label={label ?? t("deskAssists.translate.label")}
        htmlFor={boxId}
        hint={stale ? t("deskAssists.translate.stale") : undefined}
      >
        <textarea
          id={boxId}
          name={spanishTextName(field)}
          lang="es"
          rows={3}
          maxLength={maxLength}
          defaultValue={defaultValue}
          className={textareaClassFor(3)}
          onInput={(event) => {
            if (!event.nativeEvent.isTrusted) return;
            const from = document.getElementById(fromId);
            if (from instanceof HTMLInputElement) from.value = "";
          }}
        />
      </Field>
      {draft ? (
        <div>
          <AssistFillButton
            // The draft answers `{ text, translatedFrom }`; this box's fields
            // are named for its subject, so the answer lands on them by id.
            draft={async () => {
              const answer = await draft();
              return answer
                ? {
                    [`#${boxId}`]: answer.text ?? "",
                    [`#${fromId}`]: answer.translatedFrom ?? "",
                  }
                : null;
            }}
            label={t("deskAssists.translate.draft")}
            pendingLabel={t("deskAssists.drafting")}
            emptyLabel={t("deskAssists.nothing")}
          />
        </div>
      ) : null}
    </div>
  );
}
