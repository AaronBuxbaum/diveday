import { and, eq, isNull, sql } from "drizzle-orm";
import { heldAtTheDoor } from "@/db/boarding/aboard-at-sea";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import { type BookingReadinessDetail, getBookingReadinessDetail } from "@/db/boarding/readiness";
import { peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { AppDb } from "@/db/client";
import { diveDayCountForSeat, welcomeCueInputsByBooking } from "@/db/day/welcome-cues";
import { nitroxCardOnFilePersonIds, verifiedNitroxPersonIds } from "@/db/gear/nitrox";
import {
  type DiverRentalFit,
  fitConfirmationForDiver,
  getRentalFit,
  type RentalFitItem,
  toDiverRentalFit,
} from "@/db/gear/rental-fit";
import { getPendingMoveAsk, type PendingMoveAsk } from "@/db/messages/inbound-messages";
import { getBookingPayment } from "@/db/money/payments";
import { canAcceptPayments, getShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookings,
  cards,
  courses,
  people,
  shops,
  tripScheduleDays,
  trips,
} from "@/db/schema/index";
import { courseCodesByBooking } from "@/db/training/course-codes";
import { getTripWithBookedOnce, listTripDives } from "@/db/trips/trips";
import { getCurrentWaiverGeneration, listSignedWaiversByPerson } from "@/db/waivers/waivers";
import {
  type CarriedPreparation,
  carriedPreparation,
} from "@/features/boarding/carried-preparation";
import { getHelpRequestForBooking, type HelpRequest } from "@/features/messages/help-requests";
import { siteSightings } from "@/features/sites/trip-sightings";
import { courseMaterialsDoneByPerson } from "@/features/training/course-materials";
import { firstActiveIntroCourse, hasActiveRefresherCourse } from "@/features/training/courses";
import { seatIsHeld } from "@/lib/boarding/no-show";
import { noCertificationStands } from "@/lib/boarding/readiness";
import { canSayRunningLate, runningLateShown } from "@/lib/boarding/running-late";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { asLevelCard } from "@/lib/certifications/card-ledger";
import type { DiveRecencyBand } from "@/lib/certifications/dive-recency";
import {
  type OfferableWelcomeCue,
  offerableWelcomeCue,
  type WelcomeHello,
} from "@/lib/day/welcome-cue";
import type { RentableItemKind, RentalPricing } from "@/lib/gear/rentals";
import { publicAppUrl } from "@/lib/messages/notifications/index";
import { seatListPriceCents, withinCancellationWindow } from "@/lib/money/deposits";
import type { DeskPayment } from "@/lib/money/desk-payment";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { type DiveDayMilestone, diveDayMilestone } from "@/lib/people/visit-milestones";
import { publicCoursePath } from "@/lib/public-site/public-routes";
import { type TicketSighting, ticketSighting } from "@/lib/sites/sightings";
import { nowDate } from "@/lib/time/clock";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";
import {
  type CourseLearningMaterial,
  type CourseScheduleDay,
  courseDaysForMeetings,
  readLearningMaterials,
} from "@/lib/training/courses";
import { type ReEntryAsk, reEntryWindowOpen } from "@/lib/training/re-entry";
import type { DiveIntent } from "@/lib/trips/dive-intent";
import { hasSailed } from "@/lib/trips/trips";
import { shopWaiverStanding } from "@/lib/waivers/waivers";

/**
 * **What `/ready` says in the first paint after a booking**, and nothing else
 * (UX review 2026-10-10, item 7).
 *
 * The page after a booking POST used to hold the diver on a whole-page
 * skeleton until {@link getReadyPageData} had finished, and that loader reads
 * the departure's entire readiness roster before it returns. The masthead and
 * the "You've got a seat" card need none of it: whose shop, which departure,
 * when, when to be at the dock, and who to greet. That is one row, so the page
 * paints it from this read and streams the thread in under it.
 *
 * Keyed by a booking id the caller has already verified through the readiness
 * capability; it reads only that booking's own row, its departure and its
 * shop, and authorizes nothing. The two `Cancelled` flags are there so the page
 * can decline the fast path for a seat or departure that is already gone and
 * fall through to the full loader, which owns those terminal cards.
 *
 * The greeting follows {@link getReadyPageData}'s rule word for word: a booking
 * whose identity is held greets the name it was booked under, never the
 * matched record's (`src/features/boarding/ready.test.ts` holds the two to each other).
 *
 * **It reads no readiness, deliberately**, which is why the card it feeds
 * claims a seat and never boarding ("You've got a seat", not "You're on the
 * boat"; dive-domain review 2026-10-12). A diver held for medical review, short
 * a certification level, with a held identity or under a course's minimum age
 * still holds the seat, so the card is true of them; whether they board is the
 * thread's to say, directly under it.
 */
const meetingDayRows = sql<{ startsAt: string; endsAt: string }[] | null>`(
        select json_agg(
          json_build_object('startsAt', d.starts_at, 'endsAt', d.ends_at) order by d.day_number
        )
        from ${tripScheduleDays} d
        where d.trip_id = ${trips.id}
      )`;

export type BookedCard = {
  courseSession?: boolean;
  days?: { startsAt: Date; endsAt: Date; meetingPlace?: string }[];
  shop: {
    name: string;
    slug: string;
    timezone: string;
    defaultLocale: (typeof shops.$inferSelect)["defaultLocale"];
    dockCallMinutes: number;
    walletPassesEnabled: boolean;
  };
  trip: { id: string; title: string; startsAt: Date; endsAt: Date };
  greetingName: string;
  pickup: { time: string | null; location: string | null };
  bookingCancelled: boolean;
  departureCancelled: boolean;
  /** This seat is the diver's 10th, 25th, 50th or 100th boat with the shop (H-20261014-boat-count-milestones), or null. */
  milestone: DiveDayMilestone | null;
  /**
   * What turns the card into a ticket (issue #4386): the day's first site photo
   * the shop uploaded, and one line from the crews' public sightings log for
   * the day's sites. Either is null when the shop has nothing to show.
   */
  ticket: { photoUrl: string | null; sighting: TicketSighting | null };
};

export async function getBookedCard(
  db: AppDb,
  { shopId, bookingId }: { shopId: string; bookingId: string },
): Promise<BookedCard | null> {
  const [row] = await db
    .select({
      status: bookings.status,
      pickupTime: bookings.pickupTime,
      hotelPickupLocation: bookings.hotelPickupLocation,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
      personName: people.fullName,
      tripId: trips.id,
      tripTitle: trips.title,
      tripCourseId: trips.courseId,
      courseScheduleDays: courses.scheduleDays,
      meetingDayRows,
      startsAt: trips.startsAt,
      endsAt: trips.endsAt,
      tripStatus: trips.status,
      shopName: shops.name,
      slug: shops.slug,
      timezone: shops.timezone,
      defaultLocale: shops.defaultLocale,
      dockCallMinutes: shops.dockCallMinutes,
      walletPassesEnabled: shops.walletPassesEnabled,
      sightingsEnabled: shops.sightingsEnabled,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .leftJoin(courses, and(eq(courses.id, trips.courseId), eq(courses.shopId, bookings.shopId)))
    .where(and(eq(bookings.id, bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  // A seat the desk released is not one the card may claim (layer 3 review,
  // dde-1 F2): no card, and the full path answers with its own.
  if (!row || row.status === "no_show") return null;
  const courseDays = courseDaysForMeetings(
    row.courseScheduleDays ?? [],
    row.meetingDayRows?.length ?? 0,
  );
  const identityHeld = row.identityUnconfirmedAt !== null;
  // A held seat speaks for a record staff have not matched to whoever booked
  // (#2082): it is told no count. Every other link is, the page right after
  // booking included (#4059).
  const [milestoneCount, ticket] = await Promise.all([
    identityHeld ? null : diveDayCountForSeat(db, shopId, bookingId),
    bookedTicket(db, shopId, row.tripId, row.sightingsEnabled),
  ]);
  const milestone = milestoneCount === null ? null : diveDayMilestone(milestoneCount);
  return {
    shop: {
      name: row.shopName,
      slug: row.slug,
      timezone: row.timezone,
      defaultLocale: row.defaultLocale,
      dockCallMinutes: row.dockCallMinutes,
      walletPassesEnabled: row.walletPassesEnabled,
    },
    trip: { id: row.tripId, title: row.tripTitle, startsAt: row.startsAt, endsAt: row.endsAt },
    courseSession: row.tripCourseId !== null,
    days: (row.meetingDayRows ?? []).map((day, index) => ({
      startsAt: new Date(day.startsAt),
      endsAt: new Date(day.endsAt),
      meetingPlace: courseDays[index]?.meetingPlace,
    })),
    greetingName: identityHeld ? row.identityBookedAs?.trim() || "" : row.personName,
    // Said even after the shop stops offering hotel pickups (the Features
    // page): a pickup already promised still happens.
    pickup: { time: row.pickupTime, location: row.hotelPickupLocation },
    bookingCancelled: row.status === "cancelled",
    departureCancelled: row.tripStatus !== "scheduled",
    milestone,
    ticket,
  };
}

/**
 * The ticket's picture and its line: the photo the public trip page leads
 * with (the first of the day's sites that has one, `dayCoverPhoto`), and the
 * sightings the public pages already show, so a shop that switched sightings
 * off is quoted nowhere.
 */
async function bookedTicket(
  db: AppDb,
  shopId: string,
  tripId: string,
  sightingsEnabled: boolean,
): Promise<BookedCard["ticket"]> {
  const dives = await listTripDives(db, shopId, tripId);
  const sites = dives.flatMap(({ diveSite }) => (diveSite ? [diveSite] : []));
  const photoUrl = sites.find((site) => site.imageUrls[0])?.imageUrls[0] ?? null;
  if (!sightingsEnabled || sites.length === 0) return { photoUrl, sighting: null };
  const now = nowDate();
  const seen = await siteSightings(
    db,
    shopId,
    sites.map((site) => site.id),
    now,
  );
  return { photoUrl, sighting: ticketSighting(sites, seen, now) };
}

/**
 * Everything the transactional `/ready` page needs, gathered from the same
 * source-of-truth queries the staff and booking surfaces use, so the diver's
 * self-serve page can never show a state those surfaces disagree with. The
 * readiness result itself still comes from the fail-closed engine; this only
 * adds the ids, contact details, rental fit, and payment capability the page
 * acts on.
 */
export type ReadyPageData = {
  paymentSettled?: boolean;
  groupHoldUntil?: Date | null;
  detail: BookingReadinessDetail;
  shop: {
    id: string;
    slug: string;
    defaultLocale: string;
    /** The shop's own currency, so the rental quote is not quoted in dollars. */
    currency: string;
    contactEmail: string | null;
    contactPhone: string | null;
    /**
     * The shop's own street address — where a diver actually meets the boat.
     * Every part is nullable and a shop can have none of it on file; the
     * readiness page renders the block (and its map) only when there is
     * something real to show, never a guessed or partial address.
     */
    address: {
      street: string | null;
      locality: string | null;
      region: string | null;
      postalCode: string | null;
      country: string | null;
    };
    rentalItems: string[];
    rentalPricing: RentalPricing;
    /** Minutes before departure the shop wants divers at the dock — the same figure the night-before email's arrival line uses. */
    dockCallMinutes: number;
    walletPassesEnabled: boolean;
    /** How the desk takes money, said after a figure owed there (fifth-loop ideas, item 21). */
    deskPayment: DeskPayment | null;
  };
  trip: {
    id: string;
    plannedDives: number;
    meetingPointLabel: string | null;
    meetingPointAddress: string | null;
    arrivalLandmark: string | null;
    arrivalParkingNote: string | null;
    arrivalTransitNote: string | null;
    arrivalLookFor: string | null;
    arrivalFirstInteraction: string | null;
    /**
     * Only what the gear step needs, never the whole catalog row: whether a
     * session of this course may run on enriched air (`nitroxAvailableOn`,
     * src/lib/gear/rentals.ts), and which rental kinds its fee includes, which
     * the sizes form asks about with no price (issue #2796). Null on an ordinary
     * charter, which the gate reads as "the shop's answer is the whole answer".
     */
    course: {
      nitroxCompatible: boolean;
      includedRentalKinds: RentableItemKind[];
      includedPersonalGear: CoursePersonalGear[];
      scheduleDays: CourseScheduleDay[];
    } | null;
    /**
     * What this seat costs on this departure (`seatListPriceCents`): the fare
     * for its participant type, or null on an unpriced trip. The thread's
     * receipt works out a balance after a deposit from it.
     */
    seatPriceCents: number | null;
  };
  person: {
    id: string;
    email: string | null;
    /** Their own recorded reading language, or null when DiveDay has never
     * heard one first-hand (docs ADR 20260731-per-person-notification-locale). */
    locale: string | null;
  };
  /**
   * **The diver's own emergency contact, read back to them on their own link**
   * (ADR 20260904-reef-all-the-way-down, D15).
   *
   * An explicit two-field projection, never the `people` row: this is the same
   * boundary `toDiverRentalFit` draws, and the next column added to `people`
   * must not reach a bearer-token page by default.
   *
   * This adds no new audience for the number. It is already on the manifest the
   * crew carries and on the waiver the diver signed; what is new is that the
   * person it belongs to can see and correct it without asking the shop.
   */
  emergencyContact: { name: string | null; phone: string | null };
  /**
   * Staff have not yet confirmed that this seat's diver is the diver record it
   * was matched to (`bookings.identity_unconfirmed_at`). Until they do, the
   * link may be in someone else's hands, so nothing read off that record —
   * emergency contact, rental fit, the kept-fit recall, nitrox cards — comes
   * back, and the actions refuse to write onto it (#2082).
   */
  identityHeld: boolean;
  /**
   * The name the page greets: the person's own, or while the seat is held the
   * name it was booked under ("" when none was typed, so the page greets
   * nobody by name). The matched person's name would tell the booker whose
   * record their email reached (issue #2125).
   */
  greetingName: string;
  /**
   * When this seat was booked. Read for one question and one only: whether the
   * shop was already holding this diver's stated fit *before* the booking
   * existed, which is what makes the "Anything changed?" step a question about
   * last time rather than about a form they filled in five minutes ago
   * (`buildThreadSteps`'s `carriedFacts`).
   */
  bookingCreatedAt: Date;
  /** They have answered that question for this seat, or null — the ordinary absent state. */
  carriedFactsConfirmedAt: Date | null;
  /**
   * A staffer kept this diver's fit after a previous trip, with the piece and
   * the day (D14). Null unless the name, the item and the time are all on file,
   * which is what stops the recall sentence half-rendering.
   */
  fitConfirmation: { staffFullName: string; item: RentalFitItem; confirmedAt: Date } | null;
  wantsNitrox: boolean;
  /**
   * The diver's own answer to "when did you last dive?", or null when they have
   * not been asked or have not said (ADR 20260821-currency-is-what-catches-people).
   * Gates nothing anywhere; `/ready` renders it as a question the diver can still
   * answer, and the staff surfaces render it as their word.
   */
  lastDivedBand: DiveRecencyBand | null;
  /**
   * What the diver said this dive is for, or null when they were not asked or
   * did not say (ADR 20260904-reef-all-the-way-down, D12). Gates nothing; the
   * booking form asks it and `/ready` is where it can be changed, which is what
   * makes the form's "change it any time" true — and what reaches the party
   * member and the walk-in who never saw a booking form at all.
   */
  diveIntent: DiveIntent | null;
  /**
   * Which of D18's three offers this diver took, or null when they were never
   * offered or took none. Only ever asked of a diver whose {@link diveIntent}
   * is `easing_back`; it informs the crew and gates nothing.
   */
  reEntryAsk: ReEntryAsk | null;
  /**
   * Whether the three offers are worth making at all: the diver said they are
   * easing back, the departure is far enough out that the shop can still act
   * (`reEntryWindowOpen`), and — for the third offer — the shop publishes a
   * refresher course to point them at. False the rest of the time, which is
   * almost always, and the query behind it only runs then.
   */
  refresherCourseOffered: boolean;
  /**
   * Present when this seat's level gate is unmet because the diver said "I'm
   * not certified yet" (`certification_not_yet`, third UX review item 23): the
   * try-it course (`is_intro_course`) the certification step points them at,
   * null when the shop publishes none. Null on every other seat.
   */
  certificationNotYet: { introCourse: { title: string; href: string } | null } | null;
  reEntryOffersOpen: boolean;
  nitroxCardVerified: boolean;
  /**
   * A live nitrox card exists for this diver, sighted or not. Only decides
   * whether the fit form still asks for one — never a fill or boarding gate
   * (`nitroxCardOnFilePersonIds`).
   */
  nitroxCardOnFile: boolean;
  /**
   * At least one live certification card on file, verified or not; false
   * while the seat is held. Decides only whether a course student's packing
   * list suggests a logbook (`packsLogbook`) — never a gate.
   */
  holdsCertification: boolean;
  /**
   * How many days this departure meets on (`trip_schedule_days`), read on a
   * course session only (0 elsewhere): its one-day plan is said on a
   * one-meeting session alone (`SessionDayPlan`).
   */
  meetingDayCount: number;
  /**
   * The departure's meeting days, each with its own window (#2558), on any
   * departure; the masthead lists them when there are more than one.
   */
  meetingDays: { startsAt: Date; endsAt: Date }[];
  /** Projected: staff-only fit columns never reach the diver's browser. */
  rentalFit: DiverRentalFit | null;
  /** The one active, non-medical day-of request this booking has made. */
  helpRequest: HelpRequest | null;
  /** The shop takes day-of help requests (the Features page); off, only an open one is shown. */
  helpRequestsOn: boolean;
  /** True when the shop can actually take a card for this trip right now. */
  canPay: boolean;
  /** This shop currently takes payment at the desk instead of online. */
  paymentsAtShop: boolean;
  /** The shop runs hotel pickups, so Day-of details asks about one (fourth UX review, item 8). */
  offersHotelPickup: boolean;
  /** Lunch is served aboard, so Day-of details asks for a lunch preference (ideas item 56). */
  lunchAboard: boolean;
  /** This diver's lunch preference; null when nothing. */
  dietaryNote: string | null;
  /**
   * This seat is priced, unpaid, and the page cannot take a card for it: the
   * money is owed at the shop, and `/ready` says how much, the party's unclaimed
   * seats included (fourth UX review, item 5).
   */
  owesAtShop: boolean;
  /**
   * What this seat is (ADR 20261007-participant-types): its price is its own,
   * and a snorkeler or a rider is not asked a diver's questions.
   */
  participantType: ParticipantType;
  /**
   * The seat may owe course forms: it is on a course session, or staff marked
   * it as a training dive for a course seat (issue #2275), whose forms are
   * then signed on the enrollment.
   */
  asksCourseForms: boolean;
  /**
   * What cancelling right now would do to any payment already captured —
   * shown before the diver commits, mirroring `refundBookingOnCancellation`'s
   * decision without moving any money. Never trust this for the actual
   * refund: the cancel action re-derives it server-side at the moment of
   * cancellation, since "now" and payment state can both move between page
   * load and submit.
   */
  cancelPreview: "refund" | "forfeit" | "no_policy" | "unpaid";
  /**
   * Lodging / hotel pickup location (free text) provided by the diver on /ready.
   */
  hotelPickupLocation: string | null;
  /**
   * Staff-set pickup time for this booking (e.g. "07:15").
   */
  pickupTime: string | null;
  /**
   * Whether a seat this diver can still release exists. Mirrors
   * `selfCancelBooking`'s own two pre-checks exactly — a plain `booked` seat,
   * on a departure that has not sailed — including its one-hour late-departure
   * buffer (AGENTS.md), so the page can never render a control that could only
   * ever come back refused. A checked-in or `no_show` seat is a day-of state a
   * pre-trip link must not flip back, and a boat that has left cannot un-take
   * someone aboard.
   */
  canCancelBooking: boolean;
  /**
   * The desk saw this diver and turned them away (H-20261015-who-may-turn-someone), rather than marking
   * them not here. After the departure the page says the shop could not take
   * them, never that they did not make it. The category is not carried: the
   * diver was there, and a bearer link is no place to print it.
   */
  turnedAway: boolean;
  /**
   * The desk released this seat (turned away, or marked not here). Before
   * the day is over the page says only that the shop released it and to talk
   * to the desk, with no category, and draws no checklist, payment or
   * running-late control (layer 3 review, dde-1 F2).
   */
  seatReleased: boolean;
  /**
   * **"Add a seat"** (UX review 2026-10-11, item 13): this booking may lead a
   * party seat added from the page. The same moment a seat may be released
   * (`canCancelBooking`), never on a held seat, and never on a party member's
   * own seat, so the page draws no control `addPartySeat` would only refuse
   * for who is asking. Capacity and admission are its own to answer.
   */
  canAddSeat: boolean;
  /**
   * **"Pay for this seat"** (issue #2474): this booking leads a party and the
   * page could open a checkout for a seat it added. A fact about the lead and
   * the shop only (a live seat on a departure still ahead, a connected
   * account, a held identity that is not); which seats are owed is
   * `PartySeatClaim.payable`.
   */
  canPayPartySeats: boolean;
  /**
   * **"Running late"** (J3). `open` is `canSayRunningLate` for this seat now —
   * booked, not checked in, from the night-before brief until a scheduled
   * departure has sailed — and `saidAt` is when the diver already said
   * so, on a seat still to arrive. The page draws the button while it is
   * open and nothing has been said, and the said line while it is open after.
   */
  runningLate: { open: boolean; saidAt: Date | null };
  /**
   * **"Ask to move"** (H-20261014-ask-to-move). Past the free-cancellation window, or on a
   * trip with none, a paid cancel returns nothing right away, so the diver
   * may ask the shop for another date instead: `open` while that ask could be
   * made — a paid seat the diver may still release, not held, on their own
   * booking — and a receipt while one about this departure stands
   * (`getPendingMoveAsk`), so the page says so rather than offering it twice. Null
   * everywhere else. The move itself is staff's.
   */
  moveAsk: "open" | PendingMoveAsk | null;
  /**
   * **The departure itself was called off** — `trips.status`, not the
   * booking's.
   *
   * The two are genuinely different facts and the page needs both. A blow-out
   * cancels the trip and deliberately leaves every booking `booked`, because
   * whether each seat is refunded stays a per-booking staff decision
   * (src/db/trips/blowouts/) — so `detail.cancelled` is false for every diver a
   * cancellation stranded, and a page reading only that told them to pack.
   */
  departureCancelled: boolean;
  /**
   * **What there would be to tell the crew about this diver** (issue #1182,
   * delight report D22) — a first trip with this shop, or a return after a long
   * gap — regardless of whether they have said yes. Null means there is nothing
   * to offer and the question is not asked at all.
   */
  welcomeOffer: OfferableWelcomeCue | null;
  /** Whether they have said yes. Their own answer, on their own link. */
  welcomeShared: boolean;
  /** What they chose to add to the hello (#2425); null without a yes. */
  welcomeHello: WelcomeHello | null;
  /**
   * What this course asks a student to work through before day 1 (ADR
   * 20261008-course-learning-materials), read through `readLearningMaterials`
   * so only `https:` links reach the page. Empty on a fun dive.
   */
  learningMaterials: CourseLearningMaterial[];
  /** The code the shop handed this student for the course's eLearning, or null. */
  elearningCode: string | null;
  /** The course sells eLearning, so the shop hands each student a code after booking. */
  elearningSold: boolean;
  /**
   * Someone marked this student's materials done, on this departure or another
   * of the same course (`courseMaterialsDoneByPerson`).
   */
  courseMaterialsDone: boolean;
  /** The session's first day has begun: the list is reference now, not a to-do. */
  courseSession?: boolean;
  courseStarted: boolean;
};

/**
 * Everything `getReadyPageData` reads beside the readiness detail: the booking
 * row, then one fan-out of the trip and the rest. Null when the booking or its
 * trip is gone.
 */
async function readyPageReads(db: AppDb, bookingId: string, now: Date) {
  const [row] = await db
    .select({
      shopId: bookings.shopId,
      groupHoldUntil: bookings.groupHoldUntil,
      tripId: bookings.tripId,
      personId: bookings.personId,
      wantsNitrox: bookings.wantsNitrox,
      participantType: bookings.participantType,
      trainingEnrollmentBookingId: bookings.trainingEnrollmentBookingId,
      lastDivedBand: bookings.lastDivedBand,
      welcomeSharedAt: bookings.welcomeSharedAt,
      welcomeHello: bookings.welcomeHello,
      courseMaterialsDoneAt: bookings.courseMaterialsDoneAt,
      diveIntent: bookings.diveIntent,
      reEntryAsk: bookings.reEntryAsk,
      hotelPickupLocation: bookings.hotelPickupLocation,
      dietaryNote: bookings.dietaryNote,
      pickupTime: bookings.pickupTime,
      status: bookings.status,
      checkedIn: seatCheckedIn,
      turnedAwayAt: bookings.turnedAwayAt,
      runningLateAt: bookings.runningLateAt,
      bookingCreatedAt: bookings.createdAt,
      carriedFactsConfirmedAt: bookings.carriedFactsConfirmedAt,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
      identityBookedAs: bookings.identityBookedAs,
      partyLeadBookingId: bookings.partyLeadBookingId,
      slug: shops.slug,
      defaultLocale: shops.defaultLocale,
      currency: shops.currency,
      contactEmail: shops.contactEmail,
      contactPhone: shops.contactPhone,
      addressStreet: shops.addressStreet,
      addressLocality: shops.addressLocality,
      addressRegion: shops.addressRegion,
      addressPostalCode: shops.addressPostalCode,
      addressCountry: shops.addressCountry,
      rentalItems: shops.rentalItems,
      rentalPricing: shops.rentalPricing,
      dockCallMinutes: shops.dockCallMinutes,
      walletPassesEnabled: shops.walletPassesEnabled,
      offersHotelPickup: shops.offersHotelPickup,
      helpRequestsOn: shops.helpRequestsEnabled,
      deskPayment: shops.deskPayment,
      personEmail: people.email,
      personLocale: people.locale,
      emergencyContactName: people.emergencyContactName,
      emergencyContactPhone: people.emergencyContactPhone,
      noCertificationDeclaredAt: people.noCertificationDeclaredAt,
      noCertificationClearedAt: people.noCertificationClearedAt,
      tripStartsAt: trips.startsAt,
      tripCourseId: trips.courseId,
      // The departure's meeting days in this same statement (#2558), in day
      // order, so the masthead's day list costs no read of its own.
      meetingDayRows,
      tripLunchAboard: trips.lunchAboard,
      // Any live card of any kind, verified or not: whether a course student
      // has dives to log (`packsLogbook`, issue #2795). A nitrox or Deep card
      // is a certified diver too. A suggestion, never a gate, so it reads every
      // kind. In this row rather than a query of its own, so the page stays
      // inside its round-trip budget.
      holdsAnyCertification: sql<boolean>`exists (select 1 from ${cards} where ${cards.shopId} = ${bookings.shopId} and ${cards.personId} = ${bookings.personId} and ${cards.deletedAt} is null)`,
    })
    .from(bookings)
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    // diveday:allow-deleted-trips: the window and course columns only; the
    // trip itself is read through `getTripWithBookedOnce`, which keeps `liveTrip()`.
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(eq(bookings.id, bookingId))
    .limit(1);
  if (!row) return null;

  // The trip and the refresher flag need only the booking row's columns, so
  // they ride the fan-out below rather than going first.

  // **D18's offers, and the one query they are worth.** Inside 24 hours of a
  // departure nobody at the shop can act on an ask, and a diver who has not
  // said they are easing back was never offered one — so both gates are
  // answered from rows already in hand, and the refresher-course lookup only
  // runs for the small set of divers who reach the third offer.
  const reEntryOffersOpen =
    row.diveIntent === "easing_back" && reEntryWindowOpen(row.tripStartsAt, now);

  const [
    trip,
    refresherCourseOffered,
    introCourse,
    materialsDoneElsewhere,
    rentalFit,
    helpRequest,
    payment,
    stripeAccount,
    nitroxVerified,
    nitroxOnFile,
    welcomeInputs,
    fitConfirmation,
    pendingMoveAsk,
    elearningCode,
  ] = await Promise.all([
    getTripWithBookedOnce(db, row.shopId, row.tripId),
    reEntryOffersOpen ? hasActiveRefresherCourse(db, row.shopId) : false,
    // Only for a diver whose "I'm not certified yet" stands: the one door the
    // certification step opens for them (third UX review, item 23).
    noCertificationStands(row) ? firstActiveIntroCourse(db, row.shopId) : null,
    // Someone marked this student's materials done on another departure of the
    // same course; asked only when this seat carries no mark of its own.
    row.courseMaterialsDoneAt === null && row.tripCourseId !== null
      ? courseMaterialsDoneByPerson(db, {
          shopId: row.shopId,
          courseId: row.tripCourseId,
          personIds: [row.personId],
          around: row.tripStartsAt,
        }).then((done) => done.has(row.personId))
      : false,
    getRentalFit(db, row.shopId, row.personId),
    getHelpRequestForBooking(db, row.shopId, bookingId, now),
    getBookingPayment(db, row.shopId, bookingId),
    getShopStripeAccount(db, row.shopId),
    verifiedNitroxPersonIds(db, row.shopId),
    nitroxCardOnFilePersonIds(db, row.shopId),
    // The same reader the manifest uses, so "First dive with us" means the
    // same thing on the diver's own page as it does under their name at the
    // rail (issue #1182).
    welcomeCueInputsByBooking(db, row.shopId, row.tripId, now, { diveDayCounts: false }),
    // Recall, not inference: who kept this diver's fit after a previous trip.
    // Read here rather than folded into `getRentalFit`'s row, because the
    // staffer's name comes from a join this page is the only caller of.
    fitConfirmationForDiver(db, row.shopId, row.personId),
    // Whether an ask to move stands (H-20261014-ask-to-move), read here with the rest rather
    // than after the cancel check it is used behind: that was two round trips
    // more for every seat past the free window. A seat that cannot be
    // released, or whose identity is held, never shows it.
    row.status === "booked" &&
    !row.checkedIn &&
    !hasSailed(row.tripStartsAt, now) &&
    row.identityUnconfirmedAt === null
      ? getPendingMoveAsk(db, row.shopId, bookingId, row.tripId)
      : null,
    // The eLearning code the shop handed this student, shown with the course
    // materials (ADR 20261120-course-elearning-codes): this one seat, in the same wave.
    row.tripCourseId !== null
      ? courseCodesByBooking(db, { shopId: row.shopId, bookingIds: [bookingId] }).then(
          (codes) => codes.get(bookingId) ?? null,
        )
      : null,
  ]);
  if (!trip) return null;
  // How many days a course session meets on, for its own day plan
  // (`SessionDayPlan`, issue #2795); a charter says no plan day. Every
  // departure's days, so a multi-day run lists its days and hours (#2558).
  const meetingDays = (row.meetingDayRows ?? []).map((day) => ({
    startsAt: new Date(day.startsAt),
    endsAt: new Date(day.endsAt),
  }));
  return {
    row,
    trip,
    refresherCourseOffered,
    introCourse,
    reEntryOffersOpen,
    rentalFit,
    helpRequest,
    payment,
    stripeAccount,
    nitroxVerified,
    nitroxOnFile,
    welcomeInputs,
    fitConfirmation,
    materialsDoneElsewhere,
    pendingMoveAsk,
    elearningCode,
    // Nothing is read off a held seat's matched person, so a held seat holds none.
    holdsCertification: row.identityUnconfirmedAt === null && row.holdsAnyCertification,
    meetingDayCount: row.tripCourseId !== null ? meetingDays.length : 0,
    meetingDays,
  };
}

export async function getReadyPageData(
  db: AppDb,
  bookingId: string,
  now: Date = nowDate(),
): Promise<ReadyPageData | null> {
  // **Two chains side by side, not one after the other** (code review
  // 2026-10-11, item 3). The readiness detail — the fail-closed engine's answer
  // for this seat — and everything else this page reads both start from the
  // booking id alone, so neither waits on the other: the page used to read the
  // detail, then the booking row, then the trip, then the refresher flag, then
  // a fan-out, five steps one after another.
  const [detail, page] = await Promise.all([
    getBookingReadinessDetail(db, bookingId),
    readyPageReads(db, bookingId, now),
  ]);
  if (!detail || !page) return null;
  const {
    row,
    trip,
    refresherCourseOffered,
    introCourse,
    reEntryOffersOpen,
    rentalFit,
    helpRequest,
    payment,
    stripeAccount,
    nitroxVerified,
    nitroxOnFile,
    welcomeInputs,
    fitConfirmation,
    materialsDoneElsewhere,
    pendingMoveAsk,
    elearningCode,
    holdsCertification,
    meetingDayCount,
    meetingDays,
  } = page;
  // `partly_refunded` settles too, or this page would invite a diver who has
  // already paid — and been handed part of it back — to pay the full price a
  // second time. The capability URL is shared by design, so anyone holding it
  // could do it (issue #699 security review). `startBookingCheckout` refuses
  // it server-side as well; this only decides whether the button is drawn.
  const settled = isCapturedPaymentStatus(payment?.status) || payment?.status === "waived";

  // This seat's own price: a snorkeler is never asked for the dive fare
  // (ADR 20261007-participant-types).
  const perDiverPriceCents = seatListPriceCents(trip, trip.course, row.participantType);
  // **Only a seat the diver still holds is payable** (layer 3 review, dde-2
  // #1): a seat the desk released may already be resold, and a capture on it
  // is money for a place the diver no longer has. `startBookingCheckout`
  // refuses it server-side as well.
  const canPay = Boolean(
    seatIsHeld(row.status) &&
      perDiverPriceCents &&
      !settled &&
      canAcceptPayments(stripeAccount) &&
      publicAppUrl(),
  );

  // `captured`, not `settled`: a waived booking has no money to give back, so
  // it reads as `unpaid` here — the same answer `refundBookingOnCancellation`
  // reaches, and the reason this preview is derived rather than stored.
  const captured = isCapturedPaymentStatus(payment?.status);
  const cancelPreview: ReadyPageData["cancelPreview"] = !captured
    ? "unpaid"
    : trip.cancellationWindowHours
      ? withinCancellationWindow(trip, now)
        ? "refund"
        : "forfeit"
      : "no_policy";

  const identityHeld = row.identityUnconfirmedAt !== null;
  const canCancelBooking =
    row.status === "booked" &&
    !row.checkedIn &&
    !hasSailed(trip.startsAt, now) &&
    // Counted aboard a boat past its time: `selfCancelBooking` refuses it (H-20261015-aboard-diver-removal-at).
    !(
      await heldAtTheDoor(db, {
        shopId: row.shopId,
        tripId: row.tripId,
        startsAt: trip.startsAt,
        now,
        bookingIds: [bookingId],
      })
    ).has(bookingId);
  // **A lead the page could charge pays before adding anyone** (security
  // review of layer 8, D3). The link is shared by design, so without this a
  // holder could add unpaid seats until the boat read full. Settled, or a
  // page that takes no payment here (pay at the dock), opens the door.
  const canAddSeat =
    canCancelBooking && !identityHeld && row.partyLeadBookingId === null && (settled || !canPay);
  // Past the free window, or with no window at all, a paid cancel returns
  // nothing right away: the diver may ask the shop to move them instead.
  const moveAskable =
    canCancelBooking &&
    !identityHeld &&
    (cancelPreview === "forfeit" || cancelPreview === "no_policy");
  const moveAsk: ReadyPageData["moveAsk"] =
    moveAskable && trip.status !== "cancelled" ? (pendingMoveAsk ?? "open") : null;

  const canPayPartySeats =
    canCancelBooking &&
    !identityHeld &&
    row.partyLeadBookingId === null &&
    canAcceptPayments(stripeAccount) &&
    Boolean(publicAppUrl()) &&
    Boolean(row.personEmail);

  return {
    detail,
    shop: {
      id: row.shopId,
      slug: row.slug,
      defaultLocale: row.defaultLocale,
      currency: row.currency,
      contactEmail: row.contactEmail,
      contactPhone: row.contactPhone,
      address: {
        street: row.addressStreet,
        locality: row.addressLocality,
        region: row.addressRegion,
        postalCode: row.addressPostalCode,
        country: row.addressCountry,
      },
      rentalItems: row.rentalItems,
      rentalPricing: row.rentalPricing,
      dockCallMinutes: row.dockCallMinutes,
      walletPassesEnabled: row.walletPassesEnabled,
      deskPayment: row.deskPayment,
    },
    trip: {
      id: row.tripId,
      plannedDives: trip.plannedDives,
      meetingPointLabel: trip.meetingPointLabel,
      meetingPointAddress: trip.meetingPointAddress,
      arrivalLandmark: trip.arrivalLandmark,
      arrivalParkingNote: trip.arrivalParkingNote,
      arrivalTransitNote: trip.arrivalTransitNote,
      arrivalLookFor: trip.arrivalLookFor,
      arrivalFirstInteraction: trip.arrivalFirstInteraction,
      course: trip.course
        ? {
            nitroxCompatible: trip.course.nitroxCompatible,
            includedRentalKinds: trip.course.includedRentalKinds,
            includedPersonalGear: trip.course.includedPersonalGear,
            scheduleDays: trip.course.scheduleDays,
          }
        : null,
      seatPriceCents: perDiverPriceCents,
    },
    person: {
      id: row.personId,
      email: row.personEmail,
      locale: row.personLocale,
    },
    emergencyContact: identityHeld
      ? { name: null, phone: null }
      : { name: row.emergencyContactName, phone: row.emergencyContactPhone },
    identityHeld,
    greetingName: identityHeld ? row.identityBookedAs?.trim() || "" : detail.person.fullName,
    bookingCreatedAt: row.bookingCreatedAt,
    carriedFactsConfirmedAt: row.carriedFactsConfirmedAt,
    fitConfirmation: identityHeld ? null : fitConfirmation,
    wantsNitrox: row.wantsNitrox,
    participantType: row.participantType,
    asksCourseForms: Boolean(trip.course) || row.trainingEnrollmentBookingId !== null,
    lastDivedBand: row.lastDivedBand,
    diveIntent: row.diveIntent,
    reEntryAsk: row.reEntryAsk,
    reEntryOffersOpen,
    refresherCourseOffered,
    certificationNotYet:
      !identityHeld &&
      detail.readiness.blockers.some((blocker) => blocker.code === "certification_not_yet")
        ? {
            introCourse: introCourse
              ? { title: introCourse.title, href: publicCoursePath(row.slug, introCourse.slug) }
              : null,
          }
        : null,
    nitroxCardVerified: !identityHeld && nitroxVerified.has(row.personId),
    nitroxCardOnFile: !identityHeld && nitroxOnFile.has(row.personId),
    holdsCertification,
    meetingDayCount,
    meetingDays,
    rentalFit: identityHeld ? null : toDiverRentalFit(rentalFit),
    helpRequest,
    // Said even after the shop stops offering hotel pickups (the Features
    // page): only the question goes (`offersHotelPickup`), and a pickup
    // already promised still happens.
    hotelPickupLocation: row.hotelPickupLocation,
    pickupTime: row.pickupTime,
    canPay,
    paymentsAtShop: !canAcceptPayments(stripeAccount) || !publicAppUrl(),
    offersHotelPickup: row.offersHotelPickup,
    helpRequestsOn: row.helpRequestsOn,
    lunchAboard: row.tripLunchAboard,
    dietaryNote: row.dietaryNote,
    paymentSettled: settled,
    groupHoldUntil: row.groupHoldUntil,
    owesAtShop: Boolean(perDiverPriceCents) && !settled && !canPay,
    cancelPreview,
    canCancelBooking,
    turnedAway: row.status === "no_show" && row.turnedAwayAt !== null,
    seatReleased: row.status === "no_show",
    canAddSeat,
    moveAsk,
    canPayPartySeats,
    runningLate: {
      open: canSayRunningLate({
        bookingStatus: row.status,
        checkedIn: row.checkedIn,
        tripStatus: trip.status,
        startsAt: trip.startsAt,
        now,
      }),
      saidAt: runningLateShown({
        bookingStatus: row.status,
        checkedIn: row.checkedIn,
        runningLateAt: row.runningLateAt,
      }),
    },
    departureCancelled: trip.status !== "scheduled",
    // `offerableWelcomeCue`, not `welcomeCueFor`: this is the diver's own page,
    // and the whole point of the question is that it can be asked before they
    // have consented. The staff surfaces read the consented one.
    welcomeOffer: offerableWelcomeCue({
      lastDivedAt: welcomeInputs.get(bookingId)?.lastDivedAt ?? null,
      nonDiver: welcomeInputs.get(bookingId)?.nonDiver ?? false,
      tripEndsAt: trip.endsAt,
      now,
    }),
    welcomeShared: row.welcomeSharedAt !== null,
    welcomeHello: row.welcomeSharedAt !== null ? row.welcomeHello : null,
    learningMaterials: readLearningMaterials(trip.course?.learningMaterials),
    elearningCode,
    elearningSold: (trip.course?.eLearningPriceCents ?? 0) > 0,
    courseMaterialsDone: row.courseMaterialsDoneAt !== null || materialsDoneElsewhere,
    courseSession: row.tripCourseId !== null,
    courseStarted: trip.startsAt.getTime() <= now.getTime(),
  };
}

/**
 * **What a blown-out day left standing**, for one diver at one shop
 * (issue #1197).
 *
 * Its own reader rather than a field on `getReadyPageData`, because only one
 * branch of `/ready` ever asks: the terminal card a stranded diver reaches when
 * their departure was called off. Every other load of that page is about a trip
 * that is still going, where these three facts are already on the page as
 * things to *do*.
 *
 * Person-scoped and shop-scoped throughout, which is the whole reason the
 * question has an answer at all — a release is signed once and carries across
 * every booking here, a card is a card, and sizes are sizes. None of it is
 * about the seat.
 */
export async function carriedPreparationForDiver(
  db: AppDb,
  input: { shopId: string; personId: string; hasRentalFit: boolean },
): Promise<CarriedPreparation[]> {
  const [levelCards, signedWaivers, waiverTemplate, signerRows, declared] = await Promise.all([
    db
      .select()
      .from(cards)
      .where(
        and(
          eq(cards.kind, "level"),
          eq(cards.shopId, input.shopId),
          eq(cards.personId, input.personId),
          isNull(cards.deletedAt),
        ),
      )
      .then((rows) => rows.map(asLevelCard)),
    listSignedWaiversByPerson(db, input.shopId, [input.personId]),
    getCurrentWaiverGeneration(db, input.shopId),
    // The guardian rule (src/lib/people/guardian.ts): a minor's solo signature is not
    // a release that was kept, so it must not be told to a stranded family as one.
    db
      .select({ dateOfBirth: people.dateOfBirth, timezone: shops.timezone })
      .from(people)
      // diveday:allow-deleted-people: the diver's own date of birth on their own token page.
      .innerJoin(shops, eq(shops.id, people.shopId))
      .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
      .limit(1),
    // The booker's "Under 18" on a seat still ahead, or on the called-off day
    // this card is about (issue #2553): a solo signature is then not kept.
    peopleMinorDeclared(db, {
      shopId: input.shopId,
      personIds: [input.personId],
      now: nowDate(),
      calledOffToo: true,
    }),
  ]);
  const signer = signerRows[0];

  return carriedPreparation({
    waiver: shopWaiverStanding({
      personSignedWaivers: signedWaivers.get(input.personId) ?? [],
      currentTemplateVersion: waiverTemplate?.materialGeneration ?? null,
      signer: signer
        ? {
            dateOfBirth: signer.dateOfBirth,
            minorDeclared: declared.has(input.personId),
            timezone: signer.timezone,
          }
        : undefined,
    }),
    certifications: levelCards,
    hasRentalFit: input.hasRentalFit,
  });
}
