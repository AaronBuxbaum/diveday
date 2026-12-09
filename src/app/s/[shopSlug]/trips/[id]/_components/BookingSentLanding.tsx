import { EntryDone } from "@/components/account/EntryShell";
import type { DiverTranslator } from "@/i18n/messages";

/**
 * **Where a booking for an already-held seat lands** (H-20260724-minimum-age-gate-fail): a repeat
 * address, or a party rolled back because one
 * member holds a seat (`bookSpot` redirects both to `?sent=1`). The page
 * renders it before the departure is read, and it says nothing about anybody,
 * so it cannot tell its visitor whether an address is on the manifest. The
 * answer is the email each of them is sent.
 */
export function BookingSentLanding({ t }: { t: DiverTranslator }) {
  return <EntryDone glyph="sent" title={t("booking.sentHeading")} text={t("booking.sentBody")} />;
}
