import { InsetGroup } from "@/components/ui/ledger";
import type { SentMessage } from "@/features/messages/person-sent-messages";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatDateTimeTz } from "@/lib/time/format";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";

/**
 * **What the shop sent this diver**: the confirmation, the reminders, the recap and the rest, one
 * line each, with how it landed.
 */
export function SentMessagesSection({
  messages,
  locale,
  timezone,
  t,
}: {
  messages: SentMessage[];
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  if (messages.length === 0) return null;
  return (
    <DiverFileGroupDisclosure
      id="sent-messages"
      label={t("divers.file.sentHeading")}
      summary={t("divers.file.sentSummary", { count: messages.length })}
    >
      <InsetGroup>
        {messages.map((message) => {
          // An address that bounced for good is refused before it is tried,
          // and reads as what it is: "Email · Bounced", then "Text · Sent".
          const outcome =
            message.providerStatus && message.providerStatus !== "sent"
              ? message.providerStatus
              : message.sendErrorCode === "recipient_suppressed"
                ? "bounced"
                : message.status;
          return (
            <p key={message.id} className="px-5 py-3 text-sm sm:px-6">
              {t("divers.file.sentLine", {
                kind: t(`divers.file.sentKind.${message.kind}`),
                channel: t(`divers.file.sentChannel.${message.channel}`),
                status: t(`divers.file.sentStatus.${outcome}`),
                date: formatDateTimeTz(message.attemptedAt, locale, timezone),
              })}
            </p>
          );
        })}
      </InsetGroup>
    </DiverFileGroupDisclosure>
  );
}
