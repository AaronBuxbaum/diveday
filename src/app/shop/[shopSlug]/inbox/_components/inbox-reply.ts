import { z } from "zod";
import type { InboxRow as InboxMessageRow } from "@/db/messages/inbound-messages";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatShortDate, formatTime } from "@/lib/time/format";

/** Only a single plain address can be used as the recipient of a mailto link. */
const isEmailAddress = (address: string) => z.email().safeParse(address).success;

/** What a mail reply to this message opens with: its recipient, when there is one, its subject and the quoted words. */
export function inboxReply(
  { message, personName }: InboxMessageRow,
  { locale, timezone, t }: { locale: string; timezone: string; t: StaffTranslator },
) {
  const email = isEmailAddress(message.fromAddress)
    ? message.fromAddress.split("@").map(encodeURIComponent).join("@")
    : undefined;
  const replySubject = message.subject
    ? /^re:/i.test(message.subject.trim())
      ? message.subject
      : t("inbox.replySubject", { subject: message.subject })
    : "";
  const quoted = `${t("inbox.quoteHeader", { name: personName ?? message.fromAddress, date: formatShortDate(message.receivedAt, locale, timezone), time: formatTime(message.receivedAt, locale, timezone) })}\n${message.body
    .split(/\r?\n/)
    .map((line) => `> ${line}`)
    .join("\n")}`;
  return { email, replySubject, quoted };
}
