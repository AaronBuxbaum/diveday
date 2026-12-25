import type { ReactNode } from "react";
import { EarnedMoment } from "@/components/EarnedMoment";
import { StoredPhoto } from "@/components/StoredPhoto";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { marineLifeCard } from "@/i18n/marine-life-labels";
import type { DiverTranslator } from "@/i18n/messages";
import type { PostcardImage } from "@/lib/after-the-dive/postcard-image";
import { firstNameOf } from "@/lib/people/person-name";
import type { DiveDayMilestone } from "@/lib/people/visit-milestones";
import { isMarineLifeSlug } from "@/lib/sites/marine-life-catalog";
import type { TicketSighting } from "@/lib/sites/sightings";
import { bindTitleDash, formatOrdinal, formatShortDate } from "@/lib/time/format";
import {
  MastheadDays,
  MastheadDoors,
  type MastheadFacts,
  mastheadArrivalLine,
  mastheadWhenParts,
} from "./ReadyMasthead";
import { SaveTicket } from "./SaveTicket";
import { TicketMark } from "./TicketMark";

/** What turns the booked card into a ticket; see `getBookedCard`. */
export type BookedTicket = { photoUrl: string | null; sighting: TicketSighting | null };

/**
 * **"Seen at Molasses Reef on Tue, Nov 10: Goliath grouper"**: the ticket's one line from the
 * crews' sightings log, in the reader's words.
 */
export function ticketSightingLine(
  sighting: TicketSighting | null,
  locale: string,
  timeZone: string,
  t: DiverTranslator,
): string | null {
  if (!sighting) return null;
  const species =
    sighting.customName ??
    (isMarineLifeSlug(sighting.speciesSlug) ? marineLifeCard(sighting.speciesSlug, t).name : null);
  if (!species) return null;
  return t("booking.ticketSighting", {
    site: sighting.siteName,
    date: formatShortDate(sighting.lastSeenAt, locale, timeZone),
    species,
  });
}

/**
 * The ticket as a picture: the same facts the card says, worded for somebody
 * else's phone. No relative day ("Tomorrow" is wrong by the time a buddy
 * reads it), no link of any kind (src/lib/after-the-dive/postcard-image.ts).
 */
export function ticketPostcard(
  facts: MastheadFacts,
  greetingName: string,
  sightingLine: string | null,
  locale: string,
  t: DiverTranslator,
): PostcardImage {
  const { hours } = mastheadWhenParts(facts, locale, facts.trip.startsAt);
  return {
    shopName: facts.shop.name,
    heading: greetingName || t("ready.namelessFallback"),
    diveDayLine: formatShortDate(facts.trip.startsAt, locale, facts.shop.timezone),
    facts: [
      { label: t("booking.ticketDeparture"), value: facts.trip.title },
      { label: t("booking.ticketWhen"), value: hours },
      { label: t("booking.ticketArrive"), value: mastheadArrivalLine(facts, locale, t) },
    ],
    privateLine: sightingLine,
    recordedBy: t("booking.ticketBookedWith", { shopName: facts.shop.name }),
  };
}

/**
 * **The booked card**.
 *
 * After a booking POST this card *is* the top of the page, in place of the
 * masthead, the way the recap opens on "Welcome back, Priya": the shop's name
 * over "You've got a seat, Priya", then the departure, when, and when to be
 * at the dock. Every fact on it comes from the booking's own row, so it paints
 * in the first response while the thread streams in under it, and the thread
 * opens with the one next step directly below.
 *
 * The Logbook register: no final period or exclamation mark, no confetti,
 * no emoji, and the thread's one coral moment (ADR 20260827-the-divers-thread,
 * decision 6) spent here rather than on a separate panel under a masthead that
 * already said the same date twice. It is the page's `<h1>`, because it is the
 * page's opening.
 */
export function ReadyBookedHeader({
  facts,
  greetingName,
  milestone = null,
  locale,
  now,
  t,
  dateActions,
  ticket,
}: {
  facts: MastheadFacts;
  /** The name the booking greets, already resolved (a held identity greets the name it booked as). */
  greetingName: string;
  /** The ticket's photo and sighting; absent, the card is the plain moment. */
  ticket?: BookedTicket;
  /**
   * This seat is the diver's 10th, 25th, 50th or 100th boat with the shop
   * (H-20261014-boat-count-milestones): said once, as a count, under the arrival line. Null otherwise.
   */
  milestone?: DiveDayMilestone | null;
  locale: string;
  now: Date;
  t: DiverTranslator;
  dateActions?: ReactNode;
}) {
  const firstName = firstNameOf(greetingName, t("ready.namelessFallback"));
  const sightingLine = ticket
    ? ticketSightingLine(ticket.sighting, locale, facts.shop.timezone, t)
    : null;
  return (
    <header>
      <EarnedMoment
        as="h1"
        eyebrow={facts.shop.name}
        title={t("booking.confirmedHeading", { name: firstName })}
        media={
          ticket?.photoUrl ? (
            // Decorative, as the trip page's cover is: the title names the place.
            <StoredPhoto
              src={ticket.photoUrl}
              alt=""
              className="aspect-[2/1] w-full"
              sizes="(min-width: 640px) 33rem, 90vw"
              priority
            />
          ) : undefined
        }
      >
        <p className="font-semibold text-foreground">{bindTitleDash(facts.trip.title)}</p>
        <BookedWhen facts={facts} locale={locale} now={now} />
        <MastheadDays facts={facts} locale={locale} t={t} />
        {dateActions}
        <p className="mt-1 font-medium text-foreground">{mastheadArrivalLine(facts, locale, t)}</p>
        {milestone ? (
          <p className="mt-1">
            {t("booking.milestoneDay", {
              ordinal: formatOrdinal(milestone, locale),
              shopName: facts.shop.name,
            })}
          </p>
        ) : null}
        {sightingLine ? (
          <p className="mt-3 text-sm" data-testid="ticket-sighting">
            {sightingLine}
          </p>
        ) : null}
        {ticket ? (
          // The ticket's stub: the perforation, the mark rising once, whose
          // seat it is, and the picture to send a buddy.
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-dashed border-accent/40 pt-4">
            <span className="flex min-w-0 items-center gap-2">
              <TicketMark tripId={facts.trip.id} className="size-6 shrink-0" />
              <span className="font-medium text-foreground">{greetingName || firstName}</span>
            </span>
            <DiverIntlProvider
              locale={locale}
              timeZone={facts.shop.timezone}
              namespaces={["recap.saveImage"]}
            >
              <SaveTicket
                postcard={ticketPostcard(facts, greetingName, sightingLine, locale, t)}
                fileName={`${t("booking.ticketFileName")}.png`}
              />
            </DiverIntlProvider>
          </div>
        ) : null}
      </EarnedMoment>
      <MastheadDoors facts={facts} t={t} />
    </header>
  );
}

/**
 * **The booked card's when, on two lines**. The page a diver screenshots for the dock wrapped its
 * one line inside the time range at 390 ("7:00" / "AM to 11:30 AM"); the day and date take a line,
 * and the whole range the next, unbreakable.
 */
function BookedWhen({ facts, locale, now }: { facts: MastheadFacts; locale: string; now: Date }) {
  const { day, hours } = mastheadWhenParts(facts, locale, now);
  return (
    <p className="mt-1">
      <span className="block">{day}</span>
      <span className="block whitespace-nowrap">{hours}</span>
    </p>
  );
}
