import Link from "next/link";
import type { ReactNode } from "react";
import { tapTargetLinkClass } from "@/components/ui/button";
import type { InboxRow as InboxMessageRow } from "@/db/messages/inbound-messages";
import type { InboundKeywordIntent } from "@/db/schema";
import type { InboxSeat } from "@/features/messages/inbox-seats";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { type InboxIntent, isInboxIntent } from "@/lib/ai/assists/inbox";
import { formatTime } from "@/lib/time/format";

/** What a one-word reply was asking for (ADR 20260909-reply-keywords). */
const KEYWORD_KEYS: Record<InboundKeywordIntent, StaffMessageKey> = {
  cancel: "inbox.keyword.cancel",
  move: "inbox.keyword.move",
  confirm: "inbox.keyword.confirm",
  late: "inbox.keyword.late",
};

/** What Claude read a message as asking (ADR 20261018-claude-assists; the `inbox-sort` assist). */
const INTENT_KEYS: Record<Exclude<InboxIntent, "other">, StaffMessageKey> = {
  cancel: "assistsFront.inbox.intent.cancel",
  move: "assistsFront.inbox.intent.move",
  question: "assistsFront.inbox.intent.question",
  payment: "assistsFront.inbox.intent.payment",
  waiver: "assistsFront.inbox.intent.waiver",
  late: "assistsFront.inbox.intent.late",
};

/** Whether a seat already carries the mark, by any door. */
const marked = (seat: InboxSeat) => seat.runningLateAt !== null;

type Fact = { key: string; node: ReactNode };
type FactContext = {
  /** Whether Claude's reading of the message may be shown. */
  assisted: boolean;
  seatHref: (seat: InboxSeat) => string;
  when: (seat: InboxSeat) => string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
};

/** What the row says about one seat: its departure, what its Move will refuse, its running-late mark. */
function seatFacts(
  seat: InboxSeat,
  severalLate: boolean,
  { seatHref, when, locale, timezone, t }: FactContext,
): (Fact | null)[] {
  return [
    {
      key: `seat-${seat.bookingId}`,
      node: (
        // Above the row's stretched door (`z-0`), so it takes its own tap.
        <Link
          href={`${seatHref(seat)}#booking-${seat.bookingId}`}
          className={`${tapTargetLinkClass} relative z-10 font-medium text-primary hover:underline`}
        >
          {t("inbox.seat", { trip: seat.title, when: when(seat) })}
        </Link>
      ),
    },
    // **What the roster's Move will refuse**: an Ask to move on a party lead's seat or a
    // buddy-teamed one, said before the desk opens the roster and is refused there.
    seat.moveRefusal
      ? {
          key: `refusal-${seat.bookingId}`,
          node:
            seat.moveRefusal.kind === "leads_party"
              ? t("inbox.moveRefusal.leadsParty", { count: seat.moveRefusal.partySize })
              : t("inbox.moveRefusal.onBuddyTeam"),
        }
      : null,
    seat.runningLateAt
      ? {
          key: `late-${seat.bookingId}`,
          node: severalLate
            ? t("inbox.late.markedFor", {
                trip: seat.title,
                time: formatTime(seat.runningLateAt, locale, timezone),
              })
            : t("inbox.late.marked", {
                time: formatTime(seat.runningLateAt, locale, timezone),
              }),
        }
      : null,
  ];
}

/** The quiet line under a message, in reading order. */
export function inboxRowFacts(
  message: InboxMessageRow["message"],
  seats: readonly InboxSeat[],
  context: FactContext,
): Fact[] {
  const { assisted, t } = context;
  const done = message.answeredAt !== null;
  const severalLate = seats.filter((seat) => seat.lateWindow).length > 1;
  // A keyword reply already says what it asked; Claude's tag would repeat it.
  const intent =
    assisted &&
    !message.keywordIntent &&
    isInboxIntent(message.assistIntent) &&
    message.assistIntent !== "other"
      ? message.assistIntent
      : null;
  const factsOffered: (Fact | null)[] = [
    // The address is on the stranger's row only: for a diver on file the name above already says
    // who this is, and their address is on their record.
    message.personId ? null : { key: "from", node: message.fromAddress },
    // A LATE reply already marked the seat; the seat's own fact says so.
    message.keywordIntent && !(message.keywordIntent === "late" && seats.some(marked))
      ? { key: "keyword", node: t(KEYWORD_KEYS[message.keywordIntent]) }
      : null,
    assisted && message.assistUrgent && !done
      ? {
          key: "urgent",
          node: <span className="font-medium text-danger">{t("assistsFront.inbox.urgent")}</span>,
        }
      : null,
    intent ? { key: "intent", node: t(INTENT_KEYS[intent]) } : null,
    ...seats.flatMap((seat) => seatFacts(seat, severalLate, context)),
    message.mediaCount > 0
      ? { key: "media", node: t("inbox.attachments", { count: message.mediaCount }) }
      : null,
  ];
  return factsOffered.filter((fact): fact is Fact => fact !== null);
}
