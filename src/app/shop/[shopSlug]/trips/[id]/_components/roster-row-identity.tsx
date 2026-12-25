import { IdentityCheck } from "@/components/IdentityCheck";
import { buttonClass } from "@/components/ui/button";
import { ChoiceRow } from "@/components/ui/form";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import type { SameNameHeldSeat } from "@/db/bookings/bookings";
import { identityCheckWords } from "@/i18n/identity-check-labels";
import { rentalItemLabel } from "@/i18n/rental-labels";
import { heldContactCarry } from "@/lib/bookings/held-seat";
import { isDiver } from "@/lib/bookings/participant-types";
import { type RentableItemKind, toRentableKinds } from "@/lib/gear/rentals";
import { mailtoHref, telHref } from "@/lib/messages/contact-links";
import { maxPlausibleBirthDate } from "@/lib/people/age";
import { displayStoredPhoneWhole } from "@/lib/people/forgiving-fields";
import { formatShortDate, formatTimeTz } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import type { RosterSeat } from "./roster-seat";

/** A held seat's identity: who to contact, and the two answers that settle it. */
/**
 * What `rowIdentity` reads, and from which builder: the identity answers read the seat's own facts and nothing a builder before it drew. A test
 * builds this without running the chain.
 */
export type RowIdentityInput = Pick<
  RosterSeat,
  | "booking"
  | "person"
  | "t"
  | "arrival"
  | "shopTimezone"
  | "locale"
  | "splitAsksDateOfBirth"
  | "sameNameHeldSeats"
  | "sameNamePeople"
  | "repointIdentityAction"
  | "shopSlug"
  | "heldSeatLastDiveDay"
  | "packageDivesByBooking"
  | "confirmIdentityAction"
  | "splitIdentityAction"
  | "identityUnconfirmed"
>;

function identityContactLine(seat: RowIdentityInput) {
  const { person, t, arrival, identityUnconfirmed } = seat;
  return identityUnconfirmed ? (
    <div
      className={`flex flex-wrap items-center gap-x-3 text-sm ${arrival ? "mt-2" : "-mt-1 pb-2"}`}
      data-testid="identity-contact"
    >
      {person.email || person.phone ? (
        <>
          <span className="text-muted">
            {t("shared.identityCheck.contactOnFile", { name: person.fullName })}
          </span>
          {person.email ? (
            <a
              href={mailtoHref(person.email)}
              className={buttonClass({
                variant: "link",
                size: "sm",
                flush: true,
                className: "[overflow-wrap:anywhere]",
              })}
            >
              {person.email}
            </a>
          ) : null}
          {person.phone ? (
            <a
              href={telHref(person.phone)}
              className={buttonClass({ variant: "link", size: "sm", flush: true })}
            >
              {displayStoredPhoneWhole(person.phone)}
            </a>
          ) : null}
        </>
      ) : (
        <span className="text-muted">
          {t("shared.identityCheck.noContactOnFile", { name: person.fullName })}
        </span>
      )}
      <span className="basis-full text-muted">{t("shared.identityCheck.remindersHeld")}</span>
    </div>
  ) : null;
}

/**
 * **Unspent package dives, said before anyone takes the fare**
 * (H-20260916-unconfirmed-identity-withhold-cost: the fare stands).
 */
function packageNoteFor(seat: RowIdentityInput) {
  const { booking, person, t, packageDivesByBooking, identityUnconfirmed } = seat;
  const packageDives = isDiver(booking.participantType)
    ? (packageDivesByBooking?.get(booking.id) ?? 0)
    : 0;
  return packageDives === 0
    ? null
    : identityUnconfirmed
      ? t("trips.roster.packageDivesUnusedHeld", { name: person.fullName })
      : t("trips.roster.packageDivesUnused", { count: packageDives });
}

/**
 * **The one fact the attestation turns on** (H-20260916-unconfirmed-identity-withhold-cost): the
 * matched diver's last dive day at this shop, beside the question. It is the
 * same line the name-match prompt shows staff who seat a diver, and nothing
 * else from the matched record joins it here. Only a staff-seated hold saw
 * it before: an online hold (a public booking that reused an email under
 * another name, H-20260724-one-person-per-email) met no prompt, so the roster is the first place any
 * staffer reads it.
 *
 * "No dive days here yet" is said every time, unlike the name-match
 * prompt's sibling rule (`noDiveDayNeedsSaying`), which goes quiet when
 * every candidate lacks a day. That rule compares a list; this is one
 * deliberate question about one person, and for a walk-in who has never
 * been here the blank is itself the answer.
 */
function heldSeatEvidence(seat: RowIdentityInput) {
  const { booking, t, locale, shopTimezone, heldSeatLastDiveDay, identityUnconfirmed } = seat;
  const heldSeatLastDive = identityUnconfirmed ? heldSeatLastDiveDay?.get(booking.id) : undefined;
  return heldSeatLastDive === undefined
    ? undefined
    : heldSeatLastDive
      ? t("divers.page.confirmMatchesLastDive", {
          date: formatShortDate(heldSeatLastDive, locale, shopTimezone),
        })
      : t("divers.page.confirmMatchesNoDiveDay");
}

/** **Which emergency contact stands, asked before "Same person"**. */
function heldContactChoice(seat: RowIdentityInput) {
  const { booking, person, t, identityUnconfirmed } = seat;
  const contactsDiffer =
    identityUnconfirmed &&
    heldContactCarry(
      {
        heldName: booking.heldEmergencyContactName ?? null,
        heldPhone: booking.heldEmergencyContactPhone ?? null,
        recordName: person.emergencyContactName ?? null,
        recordPhone: person.emergencyContactPhone ?? null,
      },
      undefined,
    ) === "differs";
  return contactsDiffer ? (
    <fieldset className="pb-2" data-testid="held-contact-choice">
      <legend className="text-sm text-muted">{t("trips.roster.heldContactChoice")}</legend>
      <ChoiceRow type="radio" name="heldContact" value="use_held" required>
        {t("trips.roster.heldContactUseHeld", {
          contactName: booking.heldEmergencyContactName ?? "",
          phone: displayStoredPhoneWhole(booking.heldEmergencyContactPhone ?? ""),
        })}
      </ChoiceRow>
      <ChoiceRow type="radio" name="heldContact" value="keep_record" required>
        {t("trips.roster.heldContactKeepRecord", {
          contactName: person.emergencyContactName ?? "",
          phone: displayStoredPhoneWhole(person.emergencyContactPhone ?? ""),
          name: person.fullName,
        })}
      </ChoiceRow>
    </fieldset>
  ) : null;
}

function sameNameSeatsPrompt(seat: RowIdentityInput, sameNameSeats: readonly SameNameHeldSeat[]) {
  const { booking, t, locale, shopTimezone } = seat;
  return sameNameSeats.length > 0 && booking.identityBookedAs
    ? {
        label: t("shared.identityCheck.sameNameSeats", {
          count: sameNameSeats.length,
          bookedAs: booking.identityBookedAs,
          departures: cachedListFormat(locale, { type: "conjunction" }).format(
            sameNameSeats.map((namesake) =>
              t("shared.identityCheck.sameNameDeparture", {
                date: formatShortDate(namesake.startsAt, locale, shopTimezone),
                // The time too, so a same-day morning and afternoon run can be told apart.
                time: formatTimeTz(namesake.startsAt, locale, shopTimezone),
                trip: namesake.tripTitle,
              }),
            ),
          ),
        }),
        bookingIds: sameNameSeats.map((namesake) => namesake.bookingId),
      }
    : undefined;
}

export function rowIdentity(seat: RowIdentityInput) {
  const {
    booking,
    person,
    t,
    locale,
    splitAsksDateOfBirth,
    sameNameHeldSeats,
    sameNamePeople,
    repointIdentityAction,
    shopSlug,
    confirmIdentityAction,
    splitIdentityAction,
    identityUnconfirmed,
  } = seat;
  const sameNameSeats = sameNameHeldSeats?.get(booking.id) ?? [];
  const paidGear = identityUnconfirmed
    ? toRentableKinds(booking.paidRentalKinds ?? []).filter(
        (kind): kind is RentableItemKind => kind !== "nitrox",
      )
    : [];
  /**
   * **A held seat's two answers stand in the open, under its reason line**. The seat attached
   * itself to an existing diver on something short of proof — a name tapped off the counter's
   * prompt (H-20260724-one-person-per-email) — and the reason line names both people.
   */
  const identityCheck = identityUnconfirmed ? (
    <IdentityCheck
      bookingId={booking.id}
      bookedAs={booking.identityBookedAs}
      words={identityCheckWords(t, person.fullName)}
      splitAction={splitIdentityAction}
      asksDateOfBirth={
        splitAsksDateOfBirth || sameNameSeats.some((namesake) => namesake.asksDateOfBirth)
      }
      maxDateOfBirth={maxPlausibleBirthDate()}
      sameNameSeats={sameNameSeatsPrompt(seat, sameNameSeats)}
      otherPeople={(sameNamePeople?.get(booking.id) ?? []).map((other) => ({
        ...other,
        href: `/shop/${shopSlug}/divers/${other.personId}`,
      }))}
      repointAction={repointIdentityAction}
      className="pb-3"
      confirm={
        <form action={confirmIdentityAction}>
          <input type="hidden" name="bookingId" value={booking.id} />
          {heldContactChoice(seat)}
          {paidGear.length > 0 ? (
            <ChoiceRow type="checkbox" name="applyPaidGear" defaultChecked className="pb-2">
              {t("trips.roster.applyPaidGear", {
                pieces: cachedListFormat(locale, { style: "long", type: "conjunction" }).format(
                  paidGear.map((kind) => rentalItemLabel(t, kind)),
                ),
              })}
            </ChoiceRow>
          ) : null}
          <InlineConfirm
            triggerLabel={t("shared.identityCheck.same")}
            ariaLabel={t("shared.identityCheck.sameAria", { name: person.fullName })}
            message={t("trips.roster.confirmIdentityMessage", { name: person.fullName })}
            evidence={heldSeatEvidence(seat)}
            confirmLabel={t("trips.roster.identityConfirmButton")}
            cancelLabel={t("words.dismiss.neverMind")}
            pendingLabel={t("words.busy.confirming")}
            triggerClassName={buttonClass({ variant: "secondary", size: "sm" })}
          />
        </form>
      }
    />
  ) : null;
  return {
    identityContact: identityContactLine(seat),
    packageNote: packageNoteFor(seat),
    identityCheck,
  };
}

export type RowIdentity = ReturnType<typeof rowIdentity>;
