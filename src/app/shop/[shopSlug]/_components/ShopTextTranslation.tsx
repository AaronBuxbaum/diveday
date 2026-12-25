import type { DbExecutor } from "@/db/client";
import { readsTranslations, readTranslations } from "@/db/shop-setup/shop-text-translations";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import {
  sourceDigest,
  type TranslatableKind,
  translationBoxId,
} from "@/lib/ai/assists/shop-translate";
import { draftTranslationAction, saveTranslationAction } from "../content-assist-actions";
import { TranslationEditor } from "./TranslationEditor";

const TRANSLATION_WORDS = [
  "deskAssists.translate",
  "deskAssists.drafting",
  "words.busy.saving",
] as const;

/** One Spanish box's subject and what it holds now. */
export type TranslationBox = {
  kind: TranslatableKind;
  id: string;
  field: string;
  text: string;
  /** The digest of the English the saved Spanish translates, or "". */
  translatedFrom: string;
  stale: boolean;
};

/**
 * The Spanish box for one of the shop's own fields, read from `shop_text_translations`, or null
 * when there is no box to draw: a shop whose own language is Spanish (its divers already read the
 * original), a field with no original yet, or a read that failed (the editor around it still
 * renders; a translation box is never why a page breaks).
 */
export async function loadTranslationBox(
  db: DbExecutor,
  shop: { id: string; defaultLocale: string },
  subject: { kind: TranslatableKind; id: string; field: string },
  original: string | null,
): Promise<TranslationBox | null> {
  if (!readsTranslations("es-ES", shop.defaultLocale) || !original?.trim()) return null;
  try {
    const stored = (await readTranslations(db, shop.id, subject.kind, [subject.id])).get(
      `${subject.id}:${subject.field}`,
    );
    return {
      ...subject,
      text: stored?.text ?? "",
      translatedFrom: stored?.text ? stored.sourceDigest : "",
      stale: Boolean(stored && stored.sourceDigest !== sourceDigest(original)),
    };
  } catch {
    return null;
  }
}

export function ShopTextTranslation({
  box,
  canAssist,
  locale,
  timeZone,
  maxLength,
  label,
}: {
  box: TranslationBox | null;
  canAssist: boolean;
  locale: string;
  timeZone: string;
  maxLength: number;
  /** When the page has more than one box, which one this is. */
  label: string;
}) {
  if (!box) return null;
  const { kind, id, field } = box;
  return (
    <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={TRANSLATION_WORDS}>
      <TranslationEditor
        boxId={translationBoxId(kind, id, field)}
        defaultValue={box.text}
        translatedFrom={box.translatedFrom}
        stale={box.stale}
        maxLength={maxLength}
        save={saveTranslationAction.bind(null, { kind, id, field })}
        draft={canAssist ? draftTranslationAction.bind(null, { kind, id, field }) : undefined}
        label={label}
      />
    </StaffIntlProvider>
  );
}
