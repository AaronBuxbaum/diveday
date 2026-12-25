import Link from "next/link";
import { Fragment } from "react";
import { languageName } from "@/components/assists/language-name";
import { tapTargetLinkClass } from "@/components/ui/button";
import { LedgerRow } from "@/components/ui/ledger";
import type { InboxRow as InboxMessageRow } from "@/db/messages/inbound-messages";
import type { InboxSeat } from "@/features/messages/inbox-seats";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { type InboxChannel, inboxMessageAnchor } from "@/lib/messages/inbox";
import { shopPath } from "@/lib/platform/staff-notices";
import { InboxRowActs } from "./InboxRowActs";
import { inboxReply } from "./inbox-reply";
import { inboxRowFacts } from "./inbox-row-facts";
import { receivedWhen, seatWhen } from "./inbox-when";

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

/** The first line of what a diver wrote, for a list that is scanned rather than read. */
const EXCERPT_LENGTH = 140;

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
  const { email, replySubject, quoted } = inboxReply(row, { locale, timezone, t });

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
  const translation = assisted ? message.assistTranslation : null;
  const translatedFrom = translation ? languageName(message.assistLanguage, locale) : null;
  const facts = inboxRowFacts(message, seats, { assisted, seatHref, when, locale, timezone, t });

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
