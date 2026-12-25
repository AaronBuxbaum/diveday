import {
  type CardAwaitingKind,
  cardsNeedingLookCount,
  type DiverProfile,
  firstOpenOrderId,
  unpaidBookingCount,
} from "@/features/people/diver-profile";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import {
  READINESS_BLOCKERS,
  type ReadinessBlocker,
  type ReadinessBlockerCode,
  type ReadinessResult,
} from "@/lib/boarding/readiness";
import { identityReasonMessage } from "@/lib/people/identity-match";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

/**
 * **What is still open about this diver, and the one fix for each** — the
 * status ledger the record now leads with (ADR 20260827-people-not-lists,
 * decision 1: "this diver, ready or not — and the one fix if not").
 *
 * The design's load-bearing silence is here rather than in the component:
 * **an empty array means the section renders nothing at all.** Not "All
 * clear", not an empty card with a heading — nothing. A record that opens on
 * a green box saying a diver is fine has spent the reader's first glance
 * telling them there is no work, which is the fact a blank space already
 * carries (`status.test.ts` pins it, and so does `DiverStatusLedger`).
 *
 * **No second detector.** Everything trip-bound comes from the readiness
 * engine the Today queue and the manifest already read
 * (`calculateReadiness` via `src/db/boarding/readiness/`), handed in by the caller;
 * this module only decides which of those blockers surface here, in what
 * order, and what the fix beside each one is. The record-level facts — a card
 * nobody has looked at, a release never signed, money outstanding, no
 * emergency contact — come straight off the profile, and each is the same
 * condition an existing surface already counts (`cardsNeedingLookCount`,
 * `shopWaiverStanding`, `unpaidBookingCount`, the roster's `missing_contact`
 * filter).
 *
 * **Rows carry codes, never sentences.** A `DiverStatusRow` names a message
 * key or hands back the `ReadinessBlocker` itself; the surface picks the
 * words (`readinessBlockerText`). That is AGENTS.md's rule for `src/lib`, and
 * it applies here for the same reason — the record and any later adopter must
 * not be able to word one condition two ways.
 *
 * The SPEC proposed `sentenceKey: string` for every row. It is a two-armed
 * union instead, because a readiness blocker's words are already single-sourced
 * in `src/i18n/readiness-labels.ts` and flattening them to a key here would
 * either duplicate that table or lose the blocker's `params` (the required
 * level, the specialty, the minimum age). Interface names in a SPEC are
 * proposals; the behaviour below is what the tests pin.
 */

/** Which part of the record a row is about — and the word the row leads with. */
export type DiverStatusKind = "certification" | "waiver" | "payment" | "contact" | "identity";

/** Where the row's one fix takes the reader. Resolved to a control by the surface. */
export type DiverStatusTarget =
  | "verify"
  | "add_card"
  | "open_booking"
  | "open_course_roster"
  | "send_waiver"
  | "collect"
  | "edit_contact";

export type DiverStatusRow = {
  kind: DiverStatusKind;
  /** `danger` when it stops this diver boarding a departure they are on; `warning` otherwise. */
  tone: "danger" | "warning";
  /**
   * The row's one sentence, as a code. Either a readiness blocker (worded by
   * `readinessBlockerText`) or a key from `staff/divers.json` with its values.
   */
  sentence:
    | { blocker: ReadinessBlocker }
    | { key: StaffMessageKey; values?: Record<string, string | number> };
  /**
   * The rest of the same family's blockers on the measured departure, said
   * after the sentence: a trip needing Deep *and* Advanced
   * showed only the level, and the specialty surfaced once the level was
   * fixed. The fix stays the first blocker's.
   */
  alsoBlockers?: ReadinessBlocker[];
  /**
   * The one fix, beside the row.
   *
   * **Optional, deliberately.** A medical hold has no act the shop can take
   * from this page — the release is held until a doctor writes back — and
   * offering "Send the waiver" beside it would send a link that
   * `issueWaiverRequest` refuses and tell a staffer to do something that
   * cannot help. A row with no fix is honest; an invented one is not.
   */
  action?: { labelKey: StaffMessageKey; target: DiverStatusTarget };
  /** The departure this row is bound to, for the quiet "on Thu, Aug 27" line. */
  tripContext?: { tripId: string; bookingId: string; startsAt: Date };
  /** The order a `collect` fix opens, when one has been raised. */
  orderId?: string;
  /** The ended course session an `open_course_roster` fix opens. */
  courseTripId?: string;
  /**
   * Which card a `verify` fix is about, when the row is about one kind. The
   * ledger lands on the first card of that kind waiting for a look
   * (`cardAwaitingAnchor`); without it, on the first card waiting at all.
   */
  verifies?: CardAwaitingKind;
};

/**
 * The kinds the record's file has a row of its own for. Money has none, and
 * neither has a seat held over who the diver is: that is a question about one
 * booking, answered on its departure.
 */
export type DiverFileKind = Exclude<DiverStatusKind, "payment" | "identity">;

/**
 * **One gap, said once: in its own file row.**
 *
 * The ledger used to sit above the file and name every gap a second time —
 * "Emergency contact · No emergency contact on file · Add one" over a Contact
 * details row reading "No emergency contact", whose door the "Add one" link
 * only scrolled down to and opened. A row about a line below it is that line
 * said twice.
 *
 * So a row whose fix is a control inside the file belongs to the file row for
 * its kind, which carries the tone, the departure and the door. The ledger
 * keeps only what the file cannot hold: money, which has no file row, and a
 * fix that leaves the page (the booking on its departure).
 */
export function foldsIntoFile(
  row: DiverStatusRow,
): row is DiverStatusRow & { kind: DiverFileKind } {
  if (row.kind === "payment" || row.kind === "identity") return false;
  const target = row.action?.target;
  return target !== "open_booking" && target !== "open_course_roster" && target !== "collect";
}

/** The record's rows, split between the ledger and the file row each gap belongs to. */
export function splitDiverStatus(rows: DiverStatusRow[]): {
  ledger: DiverStatusRow[];
  file: Partial<Record<DiverFileKind, DiverStatusRow>>;
} {
  const ledger: DiverStatusRow[] = [];
  const file: Partial<Record<DiverFileKind, DiverStatusRow>> = {};
  // One gap per file row, and the worst one: the rows arrive danger first, so
  // a date of birth that keeps the diver off a boat is what the Contact
  // details row says, ahead of a missing emergency contact.
  for (const row of rows) {
    if (foldsIntoFile(row)) file[row.kind] ??= row;
    else ledger.push(row);
  }
  return { ledger, file };
}

type BookingEntry = DiverProfile["bookings"][number];

function contextOf(entry: BookingEntry): NonNullable<DiverStatusRow["tripContext"]> {
  return { tripId: entry.trip.id, bookingId: entry.booking.id, startsAt: entry.trip.startsAt };
}

/** Is this seat still ahead of the diver? */
export function bookingIsAhead(entry: BookingEntry, now: Date): boolean {
  return (
    entry.trip.status === "scheduled" &&
    entry.booking.status !== "cancelled" &&
    !hasSailed(entry.trip.startsAt, now)
  );
}

/**
 * The departure the record's status is measured against: the soonest one this
 * diver is still on. Readiness is per-trip, so a record-level page has to pick
 * one, and the next boat is the one somebody is about to be standing beside.
 */
export function nextBookingAhead(diver: DiverProfile, now: Date = nowDate()): BookingEntry | null {
  return (
    [...diver.bookings]
      .filter((entry) => bookingIsAhead(entry, now))
      .sort((a, b) => a.trip.startsAt.getTime() - b.trip.startsAt.getTime())[0] ?? null
  );
}

/**
 * "On file" needs both a name and a number (glossary — Emergency contact), so
 * a hole in either is the row. Exactly the condition the roster's
 * `missing_contact` view narrows by (`src/features/people/divers/store.ts`), asked of one person.
 */
function missingEmergencyContact(diver: DiverProfile): boolean {
  return !diver.person.emergencyContactName?.trim() || !diver.person.emergencyContactPhone?.trim();
}

/**
 * **The fix beside a certification blocker, by what is actually wrong.**
 *
 * Every one of these used to offer "Verify it", which lands on the first card
 * waiting for a look. That is the right door for a card on file that nobody
 * has checked, and the wrong one for everything else: an Open Water diver
 * booked on an Advanced trip was sent to verify their unrelated Deep card, as
 * though a tap there could make them Advanced.
 *
 * - Something on file to check: **Verify it**, as before.
 * - Nothing on file at all: **Add a card**, onto the capture form.
 * - A verified card below the trip's level: **Open the booking**. No card on
 *   this page fixes it; the seat has to change, or the diver has to show a
 *   higher card, and the booking on its trip is where that conversation
 *   starts.
 * - Booked on the course that gets them there: no fix. The card is the
 *   instructor's to issue when the course ends.
 * - A course that should have got them there and has ended without a card
 *   (`endedCourseTripId`): **Open the course’s divers**, where the
 *   instructor issues the card, or the conversation with a student who did
 *   not finish starts. Applied over the table below in `certificationFix`.
 */
const CERTIFICATION_FIX: Record<
  ReadinessBlockerCode,
  { labelKey: StaffMessageKey; target: DiverStatusTarget } | null
> = (() => {
  const verify = { labelKey: "divers.status.acts.verify", target: "verify" } as const;
  const addCard = { labelKey: "divers.status.acts.addCard", target: "add_card" } as const;
  return {
    certification_pending: verify,
    certification_self_declared: verify,
    specialty_pending: verify,
    specialty_import_unconfirmed: verify,
    nitrox_pending: verify,
    nitrox_self_declared: verify,
    certification_missing: addCard,
    specialty_missing: addCard,
    nitrox_missing: addCard,
    certification_insufficient: {
      labelKey: "divers.status.acts.openBooking",
      target: "open_booking",
    },
    certification_in_training: null,
    // The diver said there is no card: the booking is where a staffer moves
    // them to a Discover Scuba or the course, as for a card below the bar.
    certification_not_yet: {
      labelKey: "divers.status.acts.openBooking",
      target: "open_booking",
    },
    // Not certification blockers; listed so a new code is a type error here.
    requirements_not_configured: null,
    identity_unconfirmed: null,
    waiver_not_sent: null,
    waiver_lapsed: null,
    waiver_runs_out: null,
    waiver_pending: null,
    medical_review: null,
    medical_not_cleared: null,
    waiver_seal_failed: null,
    guardian_signature_missing: null,
    course_form_unsigned: null,
    course_form_guardian_missing: null,
    // Fixed on the departure's roster, where the mark was made.
    training_mark_invalid: null,
    under_minimum_age: null,
    payment_due: null,
    payment_refunded: null,
    readiness_unavailable: null,
  };
})();

/** The fix for a certification blocker, the ended course's roster first. */
function certificationFix(
  blocker: ReadinessBlocker,
): { labelKey: StaffMessageKey; target: DiverStatusTarget } | null {
  if (blocker.params?.endedCourseTripId) {
    return { labelKey: "divers.status.acts.openCourseRoster", target: "open_course_roster" };
  }
  return CERTIFICATION_FIX[blocker.code];
}

/** The kind of card a certification blocker is about, for the `verify` landing. */
function blockerCardKind(blocker: ReadinessBlocker): CardAwaitingKind | undefined {
  if (blocker.code.startsWith("certification_")) return "level";
  if (blocker.code.startsWith("nitrox_")) return "nitrox";
  return blocker.params?.specialty;
}

/** The first blocker in a family, or nothing. One row per kind — a ledger, not a log. */
function firstBlockerIn(
  readiness: ReadinessResult | null,
  category: "waiver" | "certification" | "payment",
): ReadinessBlocker | null {
  return blockersIn(readiness, category)[0] ?? null;
}

/** Every blocker in a family, in the readiness engine's own order. */
function blockersIn(
  readiness: ReadinessResult | null,
  category: "waiver" | "certification" | "payment",
): ReadinessBlocker[] {
  if (readiness?.status !== "blocked") return [];
  return readiness.blockers.filter(
    (blocker) => READINESS_BLOCKERS[blocker.code].category === category,
  );
}

/** One blocker by code, on the measured departure. */
function blockerCoded(
  readiness: ReadinessResult | null,
  code: ReadinessBlockerCode,
): ReadinessBlocker | null {
  if (readiness?.status !== "blocked") return null;
  return readiness.blockers.find((blocker) => blocker.code === code) ?? null;
}

function waiverStatusRow(
  diver: DiverProfile,
  readiness: ReadinessResult | null,
  tripContext: DiverStatusRow["tripContext"],
): DiverStatusRow | null {
  const waiverBlocker = firstBlockerIn(readiness, "waiver");
  if (waiverBlocker) {
    return {
      kind: "waiver",
      tone: "danger",
      sentence: { blocker: waiverBlocker },
      // A held medical is the one waiver state nobody here can move; see the
      // `action` docstring above.
      action:
        waiverBlocker.code === "medical_review" || waiverBlocker.code === "medical_not_cleared"
          ? undefined
          : { labelKey: "divers.status.acts.sendWaiver", target: "send_waiver" },
      tripContext,
    };
  } else if (diver.waiver.state === "medical_review") {
    return { kind: "waiver", tone: "danger", sentence: { key: "divers.status.waiverHeld" } };
  } else if (diver.waiver.state === "medical_not_cleared") {
    // Its own branch above the generic one, and with no act, for the same
    // reason the hold has none: "Send the waiver" is the one offer that is
    // actively wrong here. Another link lets a diver whose physician said no
    // answer the questionnaire again and board on a fresh clean signature
    // which is the last thing this row should invite.
    return {
      kind: "waiver",
      tone: "danger",
      sentence: { key: "divers.status.waiverNotCleared" },
    };
  } else if (diver.waiver.state !== "signed") {
    return {
      kind: "waiver",
      tone: "warning",
      sentence: {
        // Its own word for a minor's solo signature: it stands,
        // and it is not enough, so "No signed release on file" would be untrue.
        key:
          diver.waiver.state === "lapsed"
            ? "divers.status.waiverExpired"
            : diver.waiver.state === "guardian_missing"
              ? "divers.status.waiverGuardianMissing"
              : "divers.status.waiverMissing",
      },
      action: { labelKey: "divers.status.acts.sendWaiver", target: "send_waiver" },
    };
  } else if (diver.waiver.medical?.overriddenRefusal) {
    // A current release signed after a physician's "no". Allowed
    // without a second physician, so a warning, with the refused record linked
    // from the waiver group.
    return {
      kind: "waiver",
      tone: "warning",
      sentence: { key: "divers.status.waiverEarlierRefusal" },
    };
  } else if (diver.waiver.medical?.overriddenReferralAt) {
    // A current release that *ended* a physician referral rather than
    // answering it. Sign-once is symmetric, so a diver who was
    // referred can be sent a fresh link and answer "no" to everything; nothing
    // is blocked, which is why this is a warning and not danger, and there is
    // no act because the fix is a conversation and then a recorded clearance.
    return {
      kind: "waiver",
      tone: "warning",
      sentence: { key: "divers.status.waiverReferralOpen" },
    };
  }
  return null;
}

/**
 * **The open items on a diver's record, worst first.**
 *
 * Mostly one row per kind: the ledger answers "what is open", and a diver
 * with three pending cards has one job, not three. Contact is the exception:
 * an age under a departure's minimum and a missing emergency contact are two
 * jobs, and `splitDiverStatus` lets the danger one speak for the file row. Danger rows (a departure
 * this diver is on will not let them board) sort above warnings (real work,
 * nobody waiting on a boat).
 *
 * `readiness` is the result for {@link nextBookingAhead}, or null when the
 * diver is on no departure at all — in which case every row here is
 * record-level and none of them is danger, because nothing is being blocked.
 */
export function buildDiverStatus(
  diver: DiverProfile,
  readiness: ReadinessResult | null,
  options: {
    now?: Date;
    collectHasSomewhereToGo?: boolean;
    /**
     * The departure the certification row is measured against, when it is not
     * the next one: a diver cleared for Sunday's reef and not for Friday's
     * wreck has a card problem today, and the next boat alone would hide it.
     * Picked by `diverStatusRows`; absent means the next departure.
     */
    certification?: { entry: BookingEntry; readiness: ReadinessResult | null };
  } = {},
): DiverStatusRow[] {
  const now = options.now ?? nowDate();
  // Defaults to yes, which is what every surface but the record can honestly
  // say: see the `collect` rows below for the one that cannot.
  const collectHasSomewhereToGo = options.collectHasSomewhereToGo ?? true;
  const next = nextBookingAhead(diver, now);
  const tripContext = next ? contextOf(next) : undefined;
  const rows: DiverStatusRow[] = [];

  const waiverRow = waiverStatusRow(diver, readiness, tripContext);
  if (waiverRow) rows.push(waiverRow);

  // --- Certifications.
  const certSource = options.certification;
  const [certBlocker, ...moreCertBlockers] = blockersIn(
    certSource ? certSource.readiness : readiness,
    "certification",
  );
  const awaiting = cardsNeedingLookCount(diver);
  if (certBlocker) {
    rows.push({
      kind: "certification",
      // Still a blocker, but a planned one: the course finishes first. Only
      // when that is every reason: finishing an Advanced course earns no Deep
      // card.
      tone: [certBlocker, ...moreCertBlockers].every(
        (blocker) => blocker.code === "certification_in_training",
      )
        ? "warning"
        : "danger",
      sentence: { blocker: certBlocker },
      ...(moreCertBlockers.length > 0 ? { alsoBlockers: moreCertBlockers } : {}),
      action: certificationFix(certBlocker) ?? undefined,
      tripContext: certSource ? contextOf(certSource.entry) : tripContext,
      verifies:
        certificationFix(certBlocker)?.target === "verify"
          ? blockerCardKind(certBlocker)
          : undefined,
      ...(certBlocker.params?.endedCourseTripId
        ? { courseTripId: certBlocker.params.endedCourseTripId }
        : {}),
    });
  } else if (awaiting > 0) {
    rows.push({
      kind: "certification",
      tone: "warning",
      sentence: { key: "divers.status.cardsWaiting", values: { count: awaiting } },
      action: { labelKey: "divers.status.acts.verify", target: "verify" },
    });
  }

  // --- Money.
  const paymentBlocker = firstBlockerIn(readiness, "payment");
  const owed = unpaidBookingCount(diver);
  const orderId = owed > 0 ? firstOpenOrderId(diver) : undefined;
  // **A fix with nowhere to go is worse than no fix**, and `collect` is the one
  // row that can have nowhere to go.
  //
  // With an order raised, the act opens that order, and `orders/[id]` gates on
  // nothing beyond being staff — so it is a real page for every reader. With no
  // order, the act is `#the-story`, and the *only* act in that section is the
  // "New invoice" link, which `canRaiseInvoiceFor` removes for a reader without
  // `canPerson(…, "manageOrders")` or at a shop whose payments are not
  // connected — the second half true for everyone.
  //
  // So on the record, "Collect" could scroll a staffer to a section offering
  // them nothing and call it a fix. The **row stays**: that money is owed is
  // crew-relevant, and this ledger is a reading of the diver's standing rather
  // than a list of the viewer's permissions. It is the act that goes, exactly
  // as a held medical drops "Send the waiver" above.
  //
  // A surface whose `collect` *navigates* — the diver sheet over the day, where
  // `fixHref` resolves against the record's own path — keeps the act whatever
  // the reader may do once there, because arriving at the record is itself
  // somewhere to go. That is the default, and it is why this asks about the
  // destination rather than about the reader.
  const collectAction =
    orderId !== undefined || collectHasSomewhereToGo
      ? ({ labelKey: "divers.status.acts.collect", target: "collect" } as const)
      : undefined;
  if (paymentBlocker) {
    rows.push({
      kind: "payment",
      tone: "danger",
      sentence: { blocker: paymentBlocker },
      action: collectAction,
      tripContext,
      orderId,
    });
  } else if (owed > 0) {
    rows.push({
      kind: "payment",
      tone: "warning",
      sentence: { key: "divers.status.openBalance", values: { count: owed } },
      action: collectAction,
      orderId,
    });
  }

  // --- A seat held over who this diver is (H-20260724-one-person-per-email). Read off the
  // bookings themselves rather than the next departure's readiness, because
  // the held seat can be any boat ahead and the readiness engine raises the
  // blocker from this same flag. The answer is on that departure, so the fix
  // opens the seat there; nothing on this record can clear it.
  const held = diver.bookings
    .filter((entry) => entry.booking.identityUnconfirmedAt !== null && bookingIsAhead(entry, now))
    .sort((a, b) => a.trip.startsAt.getTime() - b.trip.startsAt.getTime())[0];
  if (held) {
    rows.push({
      kind: "identity",
      tone: "danger",
      sentence: identitySentence(held, diver.person.fullName),
      action: { labelKey: "divers.status.acts.openBooking", target: "open_booking" },
      tripContext: contextOf(held),
    });
  }

  // --- Too young for the measured departure. The fix is the
  // date of birth, which lives on the Contact details row; a correct date that
  // is still under the minimum is a conversation about the seat, and the row
  // still says which boat it is.
  const ageBlocker = blockerCoded(readiness, "under_minimum_age");
  if (ageBlocker) {
    rows.push({
      kind: "contact",
      tone: "danger",
      sentence: { blocker: ageBlocker },
      action: { labelKey: "divers.status.acts.editContact", target: "edit_contact" },
      tripContext,
    });
  }

  // --- Who to call. Never a blocker (readiness does not gate on it), always
  // worth doing before a boat leaves with this diver on it.
  if (missingEmergencyContact(diver)) {
    rows.push({
      kind: "contact",
      tone: "warning",
      sentence: { key: "divers.status.noEmergencyContact" },
      action: { labelKey: "divers.status.acts.editContact", target: "edit_contact" },
    });
  }

  return rows.sort((a, b) => Number(b.tone === "danger") - Number(a.tone === "danger"));
}

/**
 * A held seat's sentence names both people when the booking kept the name it
 * was made under (`identityReasonMessage`); otherwise it is the readiness
 * sentence every surface shares.
 */
function identitySentence(held: BookingEntry, recordName: string): DiverStatusRow["sentence"] {
  const message = identityReasonMessage({ bookedAs: held.booking.identityBookedAs }, recordName);
  return message ?? { blocker: { code: "identity_unconfirmed" } };
}
