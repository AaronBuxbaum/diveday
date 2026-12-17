import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { z } from "zod";
import { languageName } from "@/components/assists/language-name";
import { tapTargetLinkClass } from "@/components/ui/button";
import { LedgerRow } from "@/components/ui/ledger";
import type { InboxRow as InboxMessageRow } from "@/db/messages/inbound-messages";
import type { InboxSeat } from "@/features/messages/inbox-seats";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { type InboxIntent, isInboxIntent } from "@/lib/ai/assists/inbox";
import { type InboxChannel, inboxMessageAnchor } from "@/lib/messages/inbox";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatNearDay, formatShortDate, formatTime, formatWeekdayTime } from "@/lib/time/format";
import { InboxRowActs } from "./InboxRowActs";

/**
 * The channel a message came in on, in staff words. `src/db` hands over the
 * code and this picks the sentence (ADR 20260731-domain-layer-copy-leaks).
 */
const CHANNEL_KEYS: Record<InboxChannel, StaffMessageKey> = {
  email: "inbox.channel.email",
  whatsapp: "inbox.channel.whatsapp",
  sms: "inbox.channel.sms",
  page: "inbox.channel.page",
};

/**
 * What a one-word reply was asking for (ADR 20260909-reply-keywords). A row
 * whose whole body is "M" says nothing to the staffer who has to act on it,
 * and this is the sentence that fixes that — carried only on the handful of
 * messages the inbound path recognised, and absent from every message a person
 * wrote in their own words.
 */
const KEYWORD_KEYS: Record<"cancel" | "move" | "confirm" | "late", StaffMessageKey> = {
  cancel: "inbox.keyword.cancel",
  move: "inbox.keyword.move",
  confirm: "inbox.keyword.confirm",
  late: "inbox.keyword.late",
};

/**
 * What Claude read a message as asking (ADR 20261018-claude-assists; the
 * `inbox-sort` assist). "other" says nothing a staffer can use, so it has no
 * words and no fact. A tag is a hint for the eye, never an act: a cancellation
 * still goes through the reply keyword's confirm or a staffer's own tap.
 */
const INTENT_KEYS: Record<Exclude<InboxIntent, "other">, StaffMessageKey> = {
  cancel: "assistsFront.inbox.intent.cancel",
  move: "assistsFront.inbox.intent.move",
  question: "assistsFront.inbox.intent.question",
  payment: "assistsFront.inbox.intent.payment",
  waiver: "assistsFront.inbox.intent.waiver",
  late: "assistsFront.inbox.intent.late",
};

/** The first line of what a diver wrote, for a list that is scanned rather than read. */
const EXCERPT_LENGTH = 140;

/** Whether a seat already carries the mark, by any door. */
const marked = (seat: InboxSeat) => seat.runningLateAt !== null;

/** Only a single plain address can be used as the recipient of a mailto link. */
const isEmailAddress = (address: string) => z.email().safeParse(address).success;

function excerpt(body: string): string {
  const flattened = body.replace(/\s+/g, " ").trim();
  return flattened.length <= EXCERPT_LENGTH
    ? flattened
    : `${flattened.slice(0, EXCERPT_LENGTH - 1).trimEnd()}…`;
}

/**
 * A linked row opens the exact message on the diver record; an unmatched sender has no record door.
 */
export function InboxRow({
  row,
  shopSlug,
  locale,
  timezone,
  now,
  t,
  deleteAction,
  doneAction,
  seats = [],
  lateAction,
  responseAction,
}: {
  row: InboxMessageRow;
  shopSlug: string;
  locale: string;
  timezone: string;
  /** The page's clock, for "Today" and "Tomorrow" on the stamp and the seat. */
  now: Date;
  t: StaffTranslator;
  /** A prop rather than an import so this renders under jsdom. */
  deleteAction: (formData: FormData) => Promise<void>;
  /** Marks the message done (`done=true`) or puts it back (`done=false`). */
  doneAction: (formData: FormData) => Promise<void>;
  /** The open seats this message may be about, soonest first (`inboxSeats`). */
  seats?: readonly InboxSeat[];
  /** Puts the running-late mark on the chosen late-window seat; required whenever `seats` is passed. */
  lateAction?: (formData: FormData) => Promise<void>;
  /** Drafts a response to this message for staff review. */
  responseAction?: (messageId: string) => Promise<string | null>;
}) {
  const { message, personName } = row;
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

  const done = message.answeredAt !== null;
  const name = personName ?? t("inbox.unknownSender");
  const subject = message.subject?.trim() || null;
  // The record, landing on this message, first in the open view.
  const recordHref = message.personId
    ? `${shopPath(shopSlug, "divers", message.personId)}#${inboxMessageAnchor(message.id)}`
    : null;
  // A diver's full message is one tap away, so the door row keeps a one-line excerpt.
  const wordsCut = message.personId ? "truncate" : "wrap-anywhere";
  // Each seat's own roster row, by the anchor that opens it (`RosterRow`), and the same row with
  // its move open (`SeatFootActions`).
  const seatHref = (seat: InboxSeat) => shopPath(shopSlug, "trips", seat.tripId);
  // "today 1:30 PM" near the day, the weekday further out.
  const when = (seat: InboxSeat) => seatWhen(seat.startsAt, { now, locale, timezone, t });
  // The seats the running-late mark may go on, and, with more than one, each
  // mark names its departure so the desk chooses.
  const lateSeats = seats.filter((seat) => seat.lateWindow);
  const severalLate = lateSeats.length > 1;
  const assisted = responseAction !== undefined;
  // A keyword reply already says what it asked; Claude's tag would repeat it.
  const intent =
    assisted &&
    !message.keywordIntent &&
    isInboxIntent(message.assistIntent) &&
    message.assistIntent !== "other"
      ? message.assistIntent
      : null;
  const translation = assisted ? message.assistTranslation : null;
  const translatedFrom = translation ? languageName(message.assistLanguage, locale) : null;
  type Fact = { key: string; node: ReactNode };
  const facts = (
    [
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
      ...seats.flatMap((seat): (Fact | null)[] => [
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
      ]),
      message.mediaCount > 0
        ? { key: "media", node: t("inbox.attachments", { count: message.mediaCount }) }
        : null,
    ] as (Fact | null)[]
  ).filter((fact): fact is Fact => fact !== null);

  return (
    <LedgerRow
      as="li"
      stacked
      pad="lg"
      // The channel word and the date on the sender's line, not centred on
      // the sender and the message together.
      align="first-line"
      kind={{ word: t(CHANNEL_KEYS[message.channel]), tone: "neutral" }}
      trailing={
        <div className="flex items-center gap-1">
          <span className="text-sm text-muted tabular-nums">
            {receivedWhen(message.receivedAt, { now, locale, timezone, t })}
          </span>
          <InboxRowActs
            message={message}
            name={name}
            email={email}
            replySubject={replySubject}
            quoted={quoted}
            seats={seats}
            lateSeats={lateSeats}
            severalLate={severalLate}
            lateAction={lateAction}
            deleteAction={deleteAction}
            doneAction={doneAction}
            done={done}
            t={t}
            when={when}
            seatHref={seatHref}
          />
        </div>
      }
    >
      <div className="flex min-w-0 flex-col gap-1 md:flex-row md:items-baseline md:gap-4">
        <p className="min-w-0 truncate font-semibold md:w-44 md:shrink-0">
          {recordHref ? (
            <Link href={recordHref} className={`${tapTargetLinkClass} hover:underline`}>
              {name}
            </Link>
          ) : (
            name
          )}
        </p>
        <div className="min-w-0 flex-1">
          {subject ? <p className="truncate font-medium">{subject}</p> : null}
          {message.body.trim() ? (
            <p className={subject ? `mt-0.5 ${wordsCut} text-sm text-muted` : wordsCut}>
              {recordHref ? excerpt(message.body) : message.body}
            </p>
          ) : null}
          {translation && translatedFrom ? (
            <p className={`mt-0.5 ${wordsCut} text-sm text-muted`}>
              {t("assistsFront.inbox.translation", {
                language: translatedFrom,
                text: recordHref ? excerpt(translation) : translation,
              })}
            </p>
          ) : null}
          {facts.length > 0 ? (
            <p className="mt-0.5 wrap-anywhere text-sm text-muted">
              {facts.map((fact, index) => (
                <Fragment key={fact.key}>
                  {index > 0 ? " · " : null}
                  {fact.node}
                </Fragment>
              ))}
            </p>
          ) : null}
        </div>
      </div>
    </LedgerRow>
  );
}

type When = { now: Date; locale: string; timezone: string; t: StaffTranslator };

/** When a message arrived: "Today, 7:00 AM" within a day of now, "Oct 22, 8:30 AM" further out. */
function receivedWhen(at: Date, { now, locale, timezone, t }: When): string {
  const day = formatNearDay(at, now, locale, timezone) ?? formatShortDate(at, locale, timezone);
  return t("inbox.nearStamp", { day, time: formatTime(at, locale, timezone) });
}

/** The seat's departure, mid-sentence: "today 1:30 PM", or "Saturday 8:00 AM". */
function seatWhen(at: Date, { now, locale, timezone, t }: When): string {
  const day = formatNearDay(at, now, locale, timezone, { lead: false });
  return day
    ? t("inbox.nearSeat", { day, time: formatTime(at, locale, timezone) })
    : formatWeekdayTime(at, locale, timezone);
}
