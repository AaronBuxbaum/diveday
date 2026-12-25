import type { ReactNode } from "react";
import { ThreadShell } from "@/components/thread/ThreadShell";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import type { DiveDayMilestone } from "@/lib/people/visit-milestones";
import { nowDate } from "@/lib/time/clock";
import { type BookedTicket, ReadyBookedHeader } from "./ReadyBookedHeader";
import type { MastheadFacts } from "./ReadyMasthead";

/**
 * The whole booked opening: the provider, the thread's shell with the card as
 * its header, and the thread itself (`children`, streamed) under it. The page
 * renders this only while the card is true (`getBookedCard` found a live booking on a departure still to sail).
 */
export function ReadyBookedPage({
  card,
  locale,
  dateActions,
  children,
}: {
  card: MastheadFacts & {
    greetingName: string;
    milestone?: DiveDayMilestone | null;
    ticket?: BookedTicket;
  };
  locale: DiverLocale;
  dateActions: ReactNode;
  children: ReactNode;
}) {
  const t = diverTranslator(locale);
  return (
    <DiverIntlProvider
      locale={locale}
      timeZone={card.shop.timezone}
      namespaces={["rental", "common", "trip"]}
    >
      <ThreadShell
        header={
          <ReadyBookedHeader
            facts={card}
            greetingName={card.greetingName}
            milestone={card.milestone ?? null}
            ticket={card.ticket}
            locale={locale}
            now={nowDate()}
            t={t}
            dateActions={dateActions}
          />
        }
      >
        {children}
      </ThreadShell>
    </DiverIntlProvider>
  );
}
