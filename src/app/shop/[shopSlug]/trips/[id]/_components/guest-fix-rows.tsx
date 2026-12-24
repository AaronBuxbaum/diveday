import Link from "next/link";
import type { ReactNode } from "react";
import { waiverSendCopy } from "@/app/actions/waiver-send-types";
import { helpRequestControl } from "@/app/shop/[shopSlug]/_components/today/help-request-row";
import { PaymentActionControl } from "@/app/shop/[shopSlug]/_components/today/PaymentActionControl";
import { paymentActionCopy } from "@/app/shop/[shopSlug]/_components/today/payment-action-copy";
import { WaiverSendControl } from "@/app/shop/[shopSlug]/_components/today/WaiverSendControl";
import type { TodayHelpRequest } from "@/features/messages/help-requests";
import {
  type AdvisoryReason,
  type FixGuest,
  type FixItem,
  type FixListMode,
  type FixReason,
  type FixRemedy,
  fixListOf,
  quietOnFilling,
  reasonTone,
} from "@/features/trips/trip-fix-list";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { staffParticipantTypeLabel } from "@/i18n/staff-participant-labels";
import { helpRequestActionText } from "@/i18n/today-labels";
import type { ReadinessBlockerCode } from "@/lib/boarding/readiness";
import { rentalFitCompleteness } from "@/lib/gear/rentals";
import { firstNameOf } from "@/lib/people/person-name";
import { diverPhotoDisplayPath } from "@/lib/people/person-photo";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatMoneyCents, formatWeekdayTime } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { ReEntryAsk } from "@/lib/training/re-entry";
import type { FixListGuest, FixListRow, FixListSection } from "./GuestFixList";
import { RosterRow, type RosterRowContext } from "./RosterRow";
import { rowNotices } from "./roster-row-notices";
import { rowReasonLines } from "./roster-row-reasons";
import { rosterSeat } from "./roster-seat";
import { REMEDY_ACTION } from "./trip-ink";
import type { RosterEntry } from "./types";

/** A roster reason line's key, as the fix list names it. */
const LINE_REASONS: Readonly<Record<string, AdvisoryReason>> = {
  "earlier-refusal": "earlier_refusal",
  "earlier-referral": "earlier_referral",
  "more-holds": "more_holds",
  depth: "depth",
  drysuit: "drysuit",
  recency: "recency",
  waiver: "waiver_unsigned",
  payment: "payment_unpaid",
  contact: "contact_missing",
};

/** The short phrase each re-entry ask is said with on a row (domain review of layer B, F2). */
const RE_ENTRY_PHRASE_KEYS = {
  deck_word: "trips.fixList.reEntry.deckWord",
  easy_first_dive: "trips.fixList.reEntry.easyFirstDive",
  refresher_course: "trips.fixList.reEntry.refresherCourse",
} as const satisfies Record<ReEntryAsk, StaffMessageKey>;

/** What a guest asked a hand with, said on their row. */
const HELP_KIND_KEYS = {
  carry_gear: "trips.fixList.help.carryGear",
  first_timer: "trips.fixList.help.firstTimer",
  find_group: "trips.fixList.help.findGroup",
} as const satisfies Record<string, StaffMessageKey>;

/**
 * Which part of the trip's day the list is drawn for (ADR 20261117-trip-page-clock): `filling` days
 * ahead (one quiet Booked card), `ready` the day before (the remote remedies), `checkin` at the
 * desk, and `listed` once the boat has left, on a cancelled trip, or on a later phase only
 * previewed: everyone booked, folded into one line, with nothing to fix.
 */
export type FixListPhase = "filling" | "ready" | "checkin" | "listed";

/** A trip-level fix: what holds the whole boat up, and the door to it. */
export type TripFix = {
  key: string;
  text: string;
  tone: "danger" | "warning";
  action: { href: string; label: string };
};

const REMEDY_KEYS: Readonly<Record<Exclude<FixRemedy, "send_waiver">, StaffMessageKey>> = {
  take_payment: "trips.fixList.remedy.takePayment",
  review_cards: "trips.fixList.remedy.reviewCards",
  confirm_identity: "trips.fixList.remedy.confirmIdentity",
  review_medical: "trips.fixList.remedy.reviewMedical",
  course_forms: "trips.fixList.remedy.courseForms",
  add_contact: "trips.fixList.remedy.addContact",
  fit_gear: "trips.fixList.remedy.fitGear",
  arrange_help: "trips.fixList.remedy.arrangeHelp",
  open: "trips.fixList.remedy.open",
};

const REASON_KEYS: Record<FixReason, StaffMessageKey> = {
  requirements_not_configured: "trips.fixList.reason.requirementsNotConfigured",
  identity_unconfirmed: "trips.fixList.reason.identityUnconfirmed",
  waiver_not_sent: "trips.fixList.reason.waiverNotSent",
  waiver_lapsed: "trips.fixList.reason.waiverLapsed",
  waiver_runs_out: "trips.fixList.reason.waiverRunsOut",
  waiver_pending: "trips.fixList.reason.waiverPending",
  medical_review: "trips.fixList.reason.medicalReview",
  medical_not_cleared: "trips.fixList.reason.medicalNotCleared",
  waiver_seal_failed: "trips.fixList.reason.waiverSealFailed",
  guardian_signature_missing: "trips.fixList.reason.guardianSignatureMissing",
  course_form_unsigned: "trips.fixList.reason.courseFormUnsigned",
  course_form_guardian_missing: "trips.fixList.reason.courseFormGuardianMissing",
  training_mark_invalid: "trips.fixList.reason.trainingMarkInvalid",
  certification_missing: "trips.fixList.reason.certificationMissing",
  certification_pending: "trips.fixList.reason.certificationPending",
  certification_self_declared: "trips.fixList.reason.certificationSelfDeclared",
  certification_insufficient: "trips.fixList.reason.certificationInsufficient",
  certification_in_training: "trips.fixList.reason.certificationInTraining",
  certification_not_yet: "trips.fixList.reason.certificationNotYet",
  specialty_missing: "trips.fixList.reason.specialtyMissing",
  specialty_pending: "trips.fixList.reason.specialtyPending",
  specialty_import_unconfirmed: "trips.fixList.reason.specialtyImportUnconfirmed",
  nitrox_missing: "trips.fixList.reason.nitroxMissing",
  nitrox_pending: "trips.fixList.reason.nitroxPending",
  nitrox_self_declared: "trips.fixList.reason.nitroxSelfDeclared",
  under_minimum_age: "trips.fixList.reason.underMinimumAge",
  payment_due: "trips.fixList.reason.paymentDue",
  payment_refunded: "trips.fixList.reason.paymentRefunded",
  readiness_unavailable: "trips.fixList.reason.readinessUnavailable",
  earlier_refusal: "trips.fixList.reason.earlierRefusal",
  earlier_referral: "trips.fixList.reason.earlierReferral",
  waiver_unsigned: "trips.fixList.reason.waiverUnsigned",
  payment_unpaid: "trips.fixList.reason.paymentUnpaid",
  contact_missing: "trips.fixList.reason.contactMissing",
  depth: "trips.fixList.reason.depth",
  drysuit: "trips.fixList.reason.drysuit",
  fit_needed: "trips.fixList.reason.fitNeeded",
  recency: "trips.fixList.reason.recency",
  re_entry_ask: "trips.fixList.reason.reEntryAsk",
  help_requested: "trips.fixList.reason.helpRequested",
  more_holds: "trips.fixList.reason.moreHolds",
};

type Seat = {
  entry: RosterEntry;
  guest: FixGuest;
  /** Whom this guest travels with, named. */
  party: string | null;
  sendWaiver: ReactNode | null;
  /** A link can reach this guest alone, so a group send may include them. */
  waiverSendable: boolean;
  /** An email or a text can reach the guest; with neither, nothing was sent. */
  reachable: boolean;
  /**
   * Where an unreachable guest signs instead: their party's queue, or their own one-seat counter
   * queue.
   */
  counterHref: string | null;
  /** What a payment fix would take, formatted in the shop's currency. */
  owed: string | null;
  /** The guest's open help request: the row says it and holds the crew choice. */
  helpRequest: TodayHelpRequest | null;
  /** The guest's open invoice, so a money row can copy the pay link or resend it. */
  order: { id: string; hostedInvoiceUrl: string | null } | null;
  /** When the guest's next pre-trip reminder goes out. */
  reminderAt: Date | null;
  cardsHref: string;
  /** The opened guest draws the desk's tap itself, beside the blockers it answers. */
  panelHoldsArrival: boolean;
};

/**
 * The one reminder time every listed guest with a reason shares, or null when they differ or none
 * is set: Filling says it once on the card's heading row, not on every line.
 */
function sharedReminderOf(
  items: readonly FixItem[],
  byId: ReadonlyMap<string, { reminderAt: Date | null }>,
): Date | null {
  const times = new Set(
    items.flatMap((item) => {
      const at = item.reasons.length > 0 ? byId.get(item.guestId)?.reminderAt : null;
      return at ? [at.getTime()] : [];
    }),
  );
  const [only] = times;
  return times.size === 1 && only !== undefined ? new Date(only) : null;
}

/**
 * The quiet reason lines (`quietOnFilling`) every booked guest shares, in the words the rows would
 * say them: Filling says such a line once on the card's heading row ("Everyone: Check the depth"),
 * and each row keeps only what is its own.
 */
function sharedQuietOf(
  items: readonly FixItem[],
  fine: number,
  textOf: (item: FixItem, reason: FixItem["reasons"][number]) => string,
): string[] {
  if (fine > 0 || items.length < 2) return [];
  const [first, ...rest] = items.map(
    (item) =>
      new Set(
        item.reasons.filter((reason) => quietOnFilling([reason])).map((r) => textOf(item, r)),
      ),
  );
  return [...(first ?? [])].filter((text) => rest.every((texts) => texts.has(text)));
}

/** What the card's heading row already says for every guest, so a row leaves it out. */
type Said = { reminder?: boolean; lines?: string[] };

/**
 * **Filling's Booked rows and the note above them.** Each row in the ink its reasons carry in every
 * phase (`reasonTone`); a reminder time or a routine line (`quietOnFilling`) that every guest
 * shares is said once, in the note.
 */
function fillingRows<Row extends { control: unknown; openLabel: string | null }>(input: {
  list: { blocking: readonly FixItem[]; worthAMinute: readonly FixItem[]; fine: readonly string[] };
  reminderOf: (guestId: string) => Date | null;
  textOf: (item: FixItem, reason: FixItem["reasons"][number]) => string;
  row: (item: FixItem, said: Said) => Row;
  everyone: (reasons: string) => string;
  reminderLine: (at: Date) => string;
}): { rows: Row[]; note: string | undefined } {
  const { list } = input;
  const listed = [...list.blocking, ...list.worthAMinute];
  const reminder = sharedReminderOf(
    listed,
    new Map(listed.map((item) => [item.guestId, { reminderAt: input.reminderOf(item.guestId) }])),
  );
  const quiet = sharedQuietOf(listed, list.fine.length, input.textOf);
  const said: Said = { reminder: reminder !== null, lines: quiet };
  const rows = [...list.blocking, ...list.worthAMinute]
    .map((item) => input.row(item, said))
    .map((row) => ({ ...row, control: null, openLabel: null }));
  const note = [
    quiet.length > 0 ? input.everyone(quiet.join(" · ")) : null,
    reminder ? input.reminderLine(reminder) : null,
  ].filter(Boolean);
  return { rows, note: note.length > 0 ? note.join(" · ") : undefined };
}

/**
 * **One guest, read for the fix list**: the codes behind the reason lines the
 * row already says (readiness blockers, then each advisory line), so the list
 * and the opened guest can never disagree about what holds someone up.
 */
function seatOf(entry: RosterEntry, context: RosterRowContext): Seat {
  const { booking, person } = entry;
  const { rows, arrival, t, trip } = context;
  // Every reason the guest has, a depth note much of the boat shares
  // included: the list names each guest once, with all of theirs.
  const seat = rosterSeat(entry, false, { ...context, sharedAdvisoryTexts: new Set() });
  const { reasonLines } = rowReasonLines({ ...seat, ...rowNotices(seat) });
  const blocked = seat.readiness?.status === "blocked";
  // A held seat says only its own reasons (`heldSeatBlockers`); a blocked reading with none said
  // still blocks.
  const blockers: ReadinessBlockerCode[] = blocked
    ? seat.blockerTexts.length
      ? seat.blockerTexts.map(({ blocker }) => blocker.code)
      : (seat.readiness?.blockers.map((blocker) => blocker.code) ?? ["readiness_unavailable"])
    : seat.readiness
      ? []
      : ["readiness_unavailable"];
  const advisories: AdvisoryReason[] = reasonLines.flatMap((line) => {
    const reason = LINE_REASONS[line.key];
    return reason ? [reason] : [];
  });
  if (booking.reEntryAsk && seat.showsPersonDetail) advisories.push("re_entry_ask");
  const helpRequest = rows.helpRequestByBooking.get(booking.id) ?? null;
  if (helpRequest) advisories.push("help_requested");
  const fit = rentalFitCompleteness(
    rows.rentalFitByBooking.get(booking.id) ?? null,
    trip.shopRentalItems,
    booking.participantType,
  );
  if (
    seat.showsPersonDetail &&
    booking.participantType !== "rider" &&
    (fit.state !== "complete" || Boolean(rows.rentalFitByBooking.get(booking.id)?.needsStaffFitAt))
  ) {
    advisories.push("fit_needed");
  }
  const lead = booking.partyLeadBookingId ?? booking.id;
  const companions = rows.roster.filter(
    (other) =>
      other.booking.id !== booking.id &&
      (other.booking.partyLeadBookingId ?? other.booking.id) === lead,
  );
  const partyLead =
    Boolean(booking.partyLeadBookingId) ||
    rows.roster.some((other) => other.booking.partyLeadBookingId === booking.id);
  // One tap sends the link only to a guest a link can reach (the seat's own word, `rosterSeat`); a
  // party's or a counter guest's release is signed through its queue, on the opened guest.
  const { reachable } = seat;
  const control = seat.waiverControl;
  const waiverSendable = Boolean(
    control.action && reachable && !partyLead && !seat.identityUnconfirmed,
  );
  const sendWaiver = waiverSendable ? (
    <WaiverSendControl
      surface="roster"
      tripId={trip.tripId}
      bookingIds={[booking.id]}
      label={control.label}
      pendingLabel={
        control.action === "send" ? t("words.busy.sending") : t("trips.roster.resending")
      }
      confirmMessage={
        control.confirm
          ? t("trips.roster.confirmResendWaiver", { name: person.fullName })
          : undefined
      }
      className={REMEDY_ACTION}
      wrapperClassName=""
      copy={waiverSendCopy(t)}
    />
  ) : null;
  const { amountCents, currency } = seat.paymentMark;
  const owed =
    amountCents && amountCents > 0 ? formatMoneyCents(amountCents, currency, trip.locale) : null;
  return {
    entry,
    guest: {
      id: booking.id,
      blockers,
      advisories,
      checkedIn: Boolean(arrival) && entry.checkedIn,
      released:
        arrival && booking.status === "no_show"
          ? booking.turnedAwayAt
            ? "turned_away"
            : "not_here"
          : null,
    },
    party: companions.length
      ? cachedListFormat(trip.locale, { style: "long", type: "conjunction" }).format(
          companions.map((other) => other.person.fullName),
        )
      : null,
    sendWaiver,
    waiverSendable,
    reachable,
    counterHref:
      reachable || seat.identityUnconfirmed
        ? null
        : shopPath(
            trip.shopSlug,
            "trips",
            trip.tripId,
            "party",
            booking.partyLeadBookingId ?? booking.id,
            "waivers",
          ),
    owed,
    helpRequest,
    order: rows.openOrderByBooking.get(booking.id) ?? null,
    reminderAt: rows.nextReminderAtByBooking.get(booking.id) ?? null,
    cardsHref: `/shop/${trip.shopSlug}/divers/${person.id}#cards`,
    panelHoldsArrival: seat.blockerTexts.length > 0,
  };
}

/**
 * The two fixes a guest's row can make in place: the crew choice for a help
 * request, and the pay link (copy or resend) for a guest invoiced through Stripe.
 */
function seatRemedyControl(
  remedy: FixRemedy,
  seat: Seat,
  t: RosterRowContext["t"],
): { control: FixListRow["control"]; openLabel?: string } | null {
  const { helpRequest: request, order } = seat;
  if (remedy === "arrange_help" && request) {
    return {
      control: helpRequestControl(
        {
          requestId: request.id,
          revision: request.revision,
          status: request.status,
          helperPersonId: request.helperPersonId,
          helperPersonName: request.helperPersonName,
          crew: request.crew,
          meetingInstructions: request.meetingInstructions,
        },
        helpRequestActionText(t, request.helperPersonName),
        t,
      ),
    };
  }
  if (remedy === "take_payment" && seat.owed && order) {
    return {
      control: (
        <PaymentActionControl
          orderId={order.id}
          hostedInvoiceUrl={order.hostedInvoiceUrl}
          copy={paymentActionCopy(t)}
        />
      ),
      openLabel: t("trips.fixList.remedy.takeAmount", { amount: seat.owed }),
    };
  }
  return null;
}

type FixDesk = Pick<RosterRowContext, "t" | "arrival" | "trip"> & {
  phase: FixListPhase;
  mode: FixListMode;
  byId: ReadonlyMap<string, Seat>;
  list: ReturnType<typeof fixListOf>;
  tripFixes: readonly TripFix[];
};

/** The phrase for a guest with nothing to fix: what they come as, and with whom. */
function kindPhrase(seat: Seat, t: FixDesk["t"]): string | null {
  return (
    [
      seat.entry.booking.participantType === "diver"
        ? null
        : staffParticipantTypeLabel(t, seat.entry.booking.participantType),
      seat.party ? t("trips.fixList.with", { names: seat.party }) : null,
    ]
      .filter(Boolean)
      .join(" · ") || null
  );
}

/** One reason in the row's words: the amount when money is the reason, the ask when it is one. */
function reasonText(reason: FixReason, seat: Seat | undefined, t: FixDesk["t"]): string {
  if (reason === "payment_due" && seat?.owed)
    return t("trips.fixList.reason.paymentDueAmount", { amount: seat.owed });
  if (reason === "help_requested" && seat?.helpRequest)
    return t(HELP_KIND_KEYS[seat.helpRequest.kind]);
  const ask = seat?.entry.booking.reEntryAsk;
  if (reason === "re_entry_ask" && ask) return t(RE_ENTRY_PHRASE_KEYS[ask]);
  // Opened for signing, but no email or text could carry it: say so, not "sent".
  if (reason === "waiver_pending" && seat && !seat.reachable)
    return t("trips.fixList.reason.waiverNothingSent");
  return t(REASON_KEYS[reason]);
}

/** Every reason the guest has, worst first, each said once. */
function phraseOf(
  item: FixItem,
  seat: Seat | undefined,
  t: FixDesk["t"],
  omit?: string[],
): string | null {
  if (item.reasons.length === 0) return seat ? kindPhrase(seat, t) : null;
  const lines = [...new Set(item.reasons.map((reason) => reasonText(reason, seat, t)))];
  return lines.filter((line) => !omit?.includes(line)).join(" · ");
}

function callControl(seat: Seat, t: FixDesk["t"]) {
  const phone = seat.entry.person.phone;
  if (!phone) return null;
  return (
    <a href={`tel:${phone}`} className={REMEDY_ACTION}>
      {t("trips.fixList.remedy.call", {
        name: firstNameOf(seat.entry.person.fullName, seat.entry.person.fullName),
      })}
    </a>
  );
}

function remedyControl(
  remedy: FixRemedy,
  seat: Seat | undefined,
  { t, phase }: FixDesk,
): { control?: FixListRow["control"]; openLabel?: string; panelHoldsControl?: boolean } {
  if (remedy === "send_waiver" && seat?.sendWaiver)
    return { control: seat.sendWaiver, panelHoldsControl: true };
  // Nothing could be sent: the counter's QR code is the way to sign.
  if (remedy === "send_waiver" && seat?.counterHref) {
    const href = seat.counterHref;
    return {
      control: (
        <Link href={href} className={REMEDY_ACTION}>
          {t("trips.partyWaiverQueue.counter")}
        </Link>
      ),
      // The opened guest draws its own counter link beside the waiver line.
      panelHoldsControl: true,
    };
  }
  if (remedy === "review_cards" && seat)
    return {
      control: (
        <Link href={seat.cardsHref} className={REMEDY_ACTION}>
          {t(REMEDY_KEYS.review_cards)}
        </Link>
      ),
      // The opened guest's certification line carries the same door.
      panelHoldsControl: true,
    };
  const remote = seat ? seatRemedyControl(remedy, seat, t) : null;
  if (remote) return remote;
  if (remedy === "take_payment" && seat?.owed)
    return { openLabel: t("trips.fixList.remedy.takeAmount", { amount: seat.owed }) };
  // The day before, what nobody can do from the desk is a call away.
  if (phase === "ready" && seat && (remedy === "open" || remedy === "fit_gear")) {
    const call = callControl(seat, t);
    if (call) return { control: call };
  }
  return { openLabel: t(REMEDY_KEYS[remedy === "send_waiver" ? "open" : remedy]) };
}

function reminderLine(at: Date, { t, trip }: FixDesk) {
  return t("trips.fixList.reminderAt", {
    when: formatWeekdayTime(at, trip.locale, trip.shopTimezone),
  });
}

function fixRow(item: FixItem, desk: FixDesk, said: Said = {}): FixListRow {
  const { t, arrival, phase, mode, byId } = desk;
  const seat = byId.get(item.guestId);
  const tone = reasonTone(item.reasons);
  const {
    control = null,
    openLabel = null,
    panelHoldsControl = false,
  } = remedyControl(item.remedy, seat, desk);
  const reminder =
    !said.reminder &&
    seat?.reminderAt &&
    item.reasons.length > 0 &&
    (phase === "filling" || phase === "ready")
      ? reminderLine(seat.reminderAt, desk)
      : null;
  const phrase =
    [phraseOf(item, seat, t, said.lines), reminder].filter(Boolean).join(" · ") || null;
  return {
    key: item.guestId,
    guestIds: [item.guestId],
    // A guest who arrived and then went blocked says so (domain review of layer B, F3).
    phrase:
      tone === "danger" && seat?.guest.checkedIn && phrase
        ? t("trips.fixList.here", { reason: phrase })
        : phrase,
    tone,
    control,
    arrivalControl:
      mode === "checkin" && seat?.guest.checkedIn ? arrival?.controls.get(item.guestId) : null,
    panelHoldsArrival: seat?.panelHoldsArrival,
    openLabel,
    panelHoldsControl,
  };
}

/** A plain row: the guest's name, what they come as, and the desk's tap. */
function plainRow(id: string, { t, arrival, byId }: FixDesk, phrase?: string | null): FixListRow {
  const seat = byId.get(id);
  const tap = arrival?.controls.get(id) ?? null;
  return {
    key: id,
    guestIds: [id],
    phrase: phrase !== undefined ? phrase : seat ? kindPhrase(seat, t) : null,
    tone: "muted",
    control: tap,
    openLabel: null,
    panelHoldsControl: seat?.panelHoldsArrival ?? false,
  };
}

function folded(
  key: string,
  label: string,
  ids: string[],
  mark: "success" | "none",
  desk: FixDesk,
): FixListSection {
  const nameOf = (id: string) => desk.byId.get(id)?.entry.person.fullName ?? "";
  const listFormat = cachedListFormat(desk.trip.locale, { style: "long", type: "conjunction" });
  return {
    key,
    label,
    tone: "default",
    folded: { names: listFormat.format(ids.map(nameOf)), mark },
    rows: ids.map((id) => plainRow(id, desk)),
  };
}

function tripRows(tone: TripFix["tone"], { tripFixes }: FixDesk): FixListRow[] {
  return tripFixes
    .filter((fix) => fix.tone === tone)
    .map((fix) => ({
      key: `trip:${fix.key}`,
      guestIds: [],
      title: fix.text,
      phrase: null,
      tone,
      control: (
        <Link href={fix.action.href} className={REMEDY_ACTION}>
          {fix.action.label}
        </Link>
      ),
      openLabel: null,
    }));
}

/** One send that reaches every guest in a group whose waiver is the worst thing left. */
function askAll(items: readonly FixItem[], { t, trip, byId }: FixDesk): ReactNode | null {
  const ids = items.filter((item) => item.remedy === "send_waiver").map((item) => item.guestId);
  if (ids.length < 2 || !ids.every((id) => byId.get(id)?.waiverSendable)) return null;
  return (
    <WaiverSendControl
      surface="roster"
      tripId={trip.tripId}
      bookingIds={ids}
      label={t("trips.fixList.askAll", { count: ids.length })}
      pendingLabel={t("words.busy.sending")}
      className={REMEDY_ACTION}
      wrapperClassName=""
      copy={waiverSendCopy(t)}
    />
  );
}

function releasedSections(desk: FixDesk): FixListSection[] {
  const { t, list } = desk;
  return [
    folded("notHere", t("trips.fixList.groups.notHere"), list.notHere, "none", desk),
    folded("turnedAway", t("trips.fixList.groups.turnedAway"), list.turnedAway, "none", desk),
  ];
}

function cantBoardSection(desk: FixDesk): FixListSection {
  const { t, list } = desk;
  return {
    key: "cantBoard",
    label: t("trips.fixList.groups.cantBoard"),
    tone: "danger",
    action: askAll(list.blocking, desk),
    rows: [...tripRows("danger", desk), ...list.blocking.map((item) => fixRow(item, desk))],
  };
}

function worthSection(desk: FixDesk): FixListSection {
  const { t, list } = desk;
  return {
    key: "worth",
    label: t("trips.fixList.groups.worth"),
    tone: "default",
    action: askAll(list.worthAMinute, desk),
    rows: [...tripRows("warning", desk), ...list.worthAMinute.map((item) => fixRow(item, desk))],
  };
}

function fillingSections(desk: FixDesk): FixListSection[] {
  const { t, byId, list } = desk;
  const filling = fillingRows({
    list,
    reminderOf: (id) => byId.get(id)?.reminderAt ?? null,
    textOf: (item, reason) => reasonText(reason, byId.get(item.guestId), t),
    row: (item, said) => fixRow(item, desk, said),
    everyone: (reasons) => t("trips.fixList.everyone", { reasons }),
    reminderLine: (at) => reminderLine(at, desk),
  });
  return [
    {
      key: "booked",
      label: t("trips.fixList.booked"),
      tone: "default",
      note: filling.note,
      summary: {
        label: t("trips.clock.sentence.guestCount", { count: list.fine.length }),
        phrase: t("trips.fixList.nothingYet"),
        toggle: t("trips.fixList.allGuests"),
        rows: list.fine.map((id) => plainRow(id, desk)),
      },
      // Days ahead a guest's reason is said quietly, opened in place;
      // the trip's own fixes (a hull booked twice) keep their door.
      rows: [...tripRows("danger", desk), ...tripRows("warning", desk), ...filling.rows],
    },
  ];
}

function readySections(desk: FixDesk, after: ReactNode): FixListSection[] {
  const { t, list } = desk;
  return [
    cantBoardSection(desk),
    worthSection(desk),
    {
      key: "fine",
      label: t("trips.fixList.groups.fine"),
      tone: "default",
      headless: true,
      summary: {
        label: t("trips.fixList.ready", { count: list.fine.length }),
        phrase: t("trips.fixList.readyPhrase"),
        toggle: t("trips.fixList.allGuests"),
        rows: list.fine.map((id) => plainRow(id, desk)),
      },
      after,
      rows: [],
    },
  ];
}

function checkInSections(desk: FixDesk): FixListSection[] {
  const { t, mode, byId, list } = desk;
  return [
    cantBoardSection(desk),
    ...(mode === "checkin"
      ? [
          {
            key: "toCome",
            label: t("trips.fixList.groups.toCome"),
            tone: "default" as const,
            rows: list.toCome.map((item) => ({
              ...plainRow(item.guestId, desk, phraseOf(item, byId.get(item.guestId), t)),
              tone: reasonTone(item.reasons),
            })),
          },
        ]
      : []),
    worthSection(desk),
    folded(
      "fine",
      t(mode === "checkin" ? "trips.fixList.groups.here" : "trips.fixList.groups.fine"),
      list.fine,
      "success",
      desk,
    ),
  ];
}

function phaseSections(desk: FixDesk, after: ReactNode): FixListSection[] {
  const { t, phase, byId } = desk;
  if (phase === "filling") return fillingSections(desk);
  if (phase === "ready") return readySections(desk, after);
  if (phase === "checkin") return checkInSections(desk);
  const booked = [...byId.values()]
    .filter((seat) => !seat.guest.released)
    .map((seat) => seat.guest.id);
  return [folded("booked", t("trips.fixList.booked"), booked, "none", desk)];
}

/** **The guest list's sections and rows** for `GuestFixList`, by phase. */
export function guestFixRows(
  context: RosterRowContext,
  {
    phase,
    tripFixes = [],
    after,
  }: {
    phase: FixListPhase;
    tripFixes?: readonly TripFix[];
    /** Quiet lines under the ready guests ("Crew and plan are set"). */
    after?: ReactNode;
  },
): { sections: FixListSection[]; guests: FixListGuest[]; deskWorkOpen: boolean } {
  const { t, rows, arrival, trip } = context;
  const mode: FixListMode = phase === "checkin" && arrival ? "checkin" : "all";
  const seats = rows.roster.map((entry) => seatOf(entry, context));
  const byId = new Map(seats.map((seat) => [seat.guest.id, seat]));
  const list = fixListOf(
    seats.map((seat) => seat.guest),
    { mode },
  );
  const desk: FixDesk = { t, arrival, trip, phase, mode, byId, list, tripFixes };
  const sections = [...phaseSections(desk, after), ...releasedSections(desk)];

  const guests: FixListGuest[] = seats.map(({ entry }) => {
    const seat = rosterSeat(entry, false, context);
    return {
      id: entry.booking.id,
      name: entry.person.fullName,
      photoPath: seat.identityUnconfirmed ? null : diverPhotoDisplayPath(entry.person),
      panel: (
        <RosterRow
          entry={entry}
          settled={false}
          context={{ ...context, sharedAdvisoryTexts: new Set() }}
          folio
        />
      ),
    };
  });

  // The desk is finished only when nobody who has arrived still owes it
  // something; the bar's cleared line waits on this.
  const deskWorkOpen =
    list.blocking.some((item) => byId.get(item.guestId)?.guest.checkedIn) ||
    (mode === "checkin" && list.worthAMinute.length > 0);

  return { sections, guests, deskWorkOpen };
}
