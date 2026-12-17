import { EntryDone } from "@/components/account/EntryShell";
import type { DiverTranslator } from "@/i18n/messages";

/**
 * **Where a booking for an already-held seat lands** (H-20260724-minimum-age-gate-fail): a repeat
 * address, or a party rolled back because one member holds a seat (`bookSpot` redirects both to
 * `?sent=1`).
 */
export function BookingSentLanding({ t }: { t: DiverTranslator }) {
  return <EntryDone glyph="sent" title={t("booking.sentHeading")} text={t("booking.sentBody")} />;
}
