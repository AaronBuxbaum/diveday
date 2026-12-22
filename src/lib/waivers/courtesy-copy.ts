import { MEDICAL_COURTESY_ES, RELEASE_COURTESY_ES } from "@/content/waiver-courtesy-es";
import type { DiverLocale } from "@/i18n/settings";
import type { MedicalQuestionnaire } from "./medical";

export type ReleaseParagraph = { position: number; english: string; courtesy: string | null };

/** **English binds.** A paragraph gets a twin only where it is word for word one DiveDay wrote. */
export function releaseParagraphs(
  body: string,
  { locale, shopName }: { locale: DiverLocale; shopName: string },
): ReleaseParagraph[] {
  const named = (text: string) => text.replaceAll("{shop}", () => shopName);
  const twins =
    locale === "es-ES"
      ? new Map(RELEASE_COURTESY_ES.map(([english, spanish]) => [named(english), named(spanish)]))
      : null;
  return body
    .trim()
    .split(/(?:\r?\n[^\S\n]*){2,}/)
    .map((english, position) => ({
      position,
      english,
      courtesy: twins?.get(english.trim()) ?? null,
    }));
}

/** Twins by question id and box section, only for the exact form version they translate. */
export function medicalCourtesyCopy(
  questionnaire: MedicalQuestionnaire,
  locale: DiverLocale,
): Readonly<Record<string, string>> | null {
  return locale === "es-ES" &&
    questionnaire.id === MEDICAL_COURTESY_ES.questionnaireId &&
    questionnaire.version === MEDICAL_COURTESY_ES.version
    ? MEDICAL_COURTESY_ES.byId
    : null;
}
