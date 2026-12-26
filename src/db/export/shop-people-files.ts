import { certificationLevel } from "@/db/schema";
import { privatePersonPhotoId } from "@/lib/people/person-photo";
import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import type { ShopExportContext } from "./shop-context";
import type { ExportFileSpec } from "./tables";

/**
 * "Best card" for the flat contacts file: verified evidence before pending
 * claims, then the highest rung — a shop leaving with this file should hand
 * its next system the strongest honest claim per diver.
 */
function bestCertification<
  Card extends {
    level: (typeof certificationLevel.enumValues)[number];
    status: string;
  },
>(cards: Card[]): Card | undefined {
  const rank = (card: Card) =>
    (card.status === "verified" ? 1000 : 0) + certificationLevel.enumValues.indexOf(card.level);
  return cards.reduce<Card | undefined>(
    (best, card) => (!best || rank(card) > rank(best) ? card : best),
    undefined,
  );
}

/**
 * The most recent live (non-superseded) *completed* waiver for the flat
 * contacts file — a diver's round-trippable "has this shop's waiver on
 * file" signal for another DiveDay shop's importer. `medical_review` never
 * counts as accepted here: a live physician-referral hold must never be
 * mistaken for clearance by a downstream import (the importer's own
 * dedup/currency check is a second, independent guard against the same
 * mistake, but the export must not hand out a misleading signal either).
 */
function bestWaiver<
  Record extends {
    status: string;
    supersededAt: Date | null;
    signedAt: Date | null;
    completedAt: Date | null;
  },
>(records: Record[]): Record | undefined {
  const completed = records.filter((r) => r.status === "completed" && !r.supersededAt);
  const at = (r: Record) => (r.signedAt ?? r.completedAt)?.getTime() ?? 0;
  return completed.reduce<Record | undefined>(
    (best, r) => (!best || at(r) > at(best) ? r : best),
    undefined,
  );
}

/** Best-effort first/last split for import wizards; full_name stays authoritative. */
function splitName(fullName: string): { first: string; last: string } {
  const parts = fullName.trim().split(/\s+/);
  const last = parts.at(-1);
  if (last === undefined || parts.length < 2) return { first: fullName.trim(), last: "" };
  return { first: parts.slice(0, -1).join(" "), last };
}

export const PEOPLE_FILES: ExportFileSpec<ShopExportContext>[] = [
  {
    file: "contacts.csv",
    header: [
      "first_name",
      "last_name",
      "full_name",
      "email",
      "phone",
      "roles",
      "date_of_birth",
      "emergency_contact_name",
      "emergency_contact_phone",
      "certification_agency",
      "certification_level",
      "certification_number",
      "certification_status",
      // **"Said they hold no card" is not the same fact as "was never
      // asked", and in this file they were byte-identical.** The four
      // certification columns above are blank for both, which is the exact
      // ambiguity `people.no_certification_declared_at` exists to remove —
      // reintroduced for the reader most likely to act on it, since a
      // destination system importing this file prompts staff to "complete"
      // a blank record and a shop reading it in a spreadsheet reads a gap
      // as an oversight.
      //
      // It sits here, beside the certification columns, and deliberately
      // **never** as a value inside `certification_level` or
      // `certification_agency`: a "none" rung is the `certifications`-row
      // mistake the ADR refuses, one file format down, and the first
      // importer to sort or rank that column would put it on the ladder.
      "no_certification_declared_at",
      "nitrox_certified",
      "bcd_size",
      "wetsuit_size",
      "boot_size",
      "fin_size",
      "waiver_accepted",
      "waiver_signed_at",
      "waiver_source_name",
      "deleted_at",
      "created_at",
    ],
    rows: ({
      shop,
      peopleRows,
      personRolesText,
      cardsByPerson,
      nitroxVerified,
      fitByPerson,
      cardedPeople,
      waiversByPerson,
    }) =>
      peopleRows.map((row) => {
        const name = splitName(row.fullName);
        const card = bestCertification(cardsByPerson.get(row.id) ?? []);
        const fit = fitByPerson.get(row.id);
        const waiver = bestWaiver(waiversByPerson.get(row.id) ?? []);
        const waiverSignedAt = waiver
          ? calendarDateInTimezone(
              waiver.signedAt ?? waiver.completedAt ?? row.createdAt,
              shop.timezone,
            )
          : null;
        return [
          name.first,
          name.last,
          row.fullName,
          row.email,
          row.phone,
          personRolesText(row.id),
          row.dateOfBirth,
          row.emergencyContactName,
          row.emergencyContactPhone,
          card?.agency,
          card?.level,
          card?.identifier,
          card?.status,
          // Blank unless the answer still stands: cleared by a staffer,
          // refuted by a card the shop holds, or contradicted by the very
          // level this row is already exporting, and this file says nothing.
          // contacts.csv is the *interpreted* row — "the strongest honest
          // claim per diver" — so it must not hand a destination system both
          // a card and a statement that there is no card and leave it to
          // arbitrate. people.csv carries the raw pair for anyone auditing.
          //
          // The `card` test is the one `cardedPeople` cannot do and is not
          // redundant with it. A diver may declare "no card" and later
          // declare a *rung*: the writer keeps both flags and the staff
          // reader renders the rung as the later, more specific statement,
          // but `bestCertification` above ranks a still-unsighted claim too,
          // so without this the same row would ship `certification_level`
          // **and** "there is no card".
          row.noCertificationDeclaredAt &&
          !row.noCertificationClearedAt &&
          !cardedPeople.has(row.id) &&
          !card
            ? row.noCertificationDeclaredAt
            : null,
          nitroxVerified.has(row.id),
          fit?.bcdSize,
          fit?.wetsuitSize,
          fit?.bootSize,
          fit?.finSize,
          Boolean(waiver),
          waiverSignedAt,
          waiver?.signatureMethod === "imported" ? waiver.importedFromLabel : null,
          row.deletedAt,
          row.createdAt,
        ];
      }),
    note: EXPORT_FILE_NOTES["contacts.csv"],
  },
  {
    file: "people.csv",
    header: [
      "id",
      "full_name",
      "staff_photo_path",
      "diver_photo_path",
      "diver_photo_suppressed",
      "email",
      "phone",
      "roles",
      "date_of_birth",
      "dive_insurance",
      "emergency_contact_name",
      "emergency_contact_phone",
      // Staff-only in practice — set from the team settings form — but
      // the column lives on every row, so it dumps here
      // like every other fact this file carries regardless of who it's
      // ever actually populated for.
      "spoken_languages",
      // A staff member's own agreement to be named to divers on the
      // departures they crew. Same call as the languages
      // above and for the same reason: it is a fact about a person this
      // shop holds, so the shop's own copy of everything carries it.
      "crew_public_consent_at",
      // The string that consent actually publishes. It
      // travels beside the stamp because it is half of the same record:
      // a shop restoring this bundle needs to know not just that somebody
      // agreed, but to what.
      "crew_public_name",
      "public_staff_profile_enabled",
      "public_staff_profile",
      "courtesy_email_opt_out_at",
      // The diver's own "I'm not certified yet", which is a statement
      // about them and not a card — it has no row in cards.csv
      // to travel in, so it travels here or not at all (ADR
      // 20260814-self-declared-cards).
      "no_certification_declared_at",
      // And the correction, when a staffer said the diver never gave that
      // answer. Both halves travel because this is the normalized dump:
      // a cleared stamp is *superseded*, not deleted (people.no_certification_cleared_at),
      // so a file that carried only the first column would re-assert a
      // statement the shop has withdrawn. contacts.csv, which interprets
      // rather than dumps, resolves the pair down to one cell.
      "no_certification_cleared_at",
      "no_certification_cleared_by_person_id",
      // A staffer's "18 or older" at a split, and whose (H-20261007-held-seat-split-into): the age
      // answer the guardian rule read when no date was on file.
      "adult_attested_at",
      "adult_attested_by_person_id",
      // A staffer's "seen diving dry", and whose. Staff-observed,
      // never a card: it has no row in cards.csv.
      "drysuit_experience_seen_at",
      "drysuit_experience_seen_by_person_id",
      "drysuit_experience_seen_note",
      // The last dive anywhere, as staff recorded it. Their dives with the
      // shop are in bookings.csv; the record shows the later of the two.
      "last_dive_on",
      "last_dive_reported_on",
      // **Where this record came from**, as a code, set once at birth
      //. `self_registration` is a diver who put themselves on
      // file at the shop's counter QR rather than being typed in by staff
      //: it changes how a destination system should read every
      // other cell on the row — a name and a level nobody has sighted — so it
      // travels with them, and `created_at` below is when.
      "origin",
      // The seat that made this record, when a name-only seat did:
      // provenance, like the row above.
      "created_by_booking_id",
      "deleted_at",
      // Erasure travels with the bundle (ADR 20260802-diver-data-erasure).
      // Every identifying column above is already blank for such a row, so
      // without these two the destination system cannot tell a diver who
      // was erased from one whose details were simply never collected —
      // and would happily prompt staff to "complete" the record.
      "anonymized_at",
      "anonymized_by_person_id",
      // A merged-away row remains in the normalized export as a
      // redirect, so an audit or destination import can preserve the
      // original person id without resurrecting the duplicate.
      "merged_into_person_id",
      "merged_at",
      "merged_by_person_id",
      "created_at",
    ],
    rows: ({ peopleRows, personRolesText }) =>
      peopleRows.map((row) => [
        row.id,
        row.fullName,
        row.staffPhotoPath,
        privatePersonPhotoId(row.diverPhotoPath)
          ? `photos/private-person-photos/${privatePersonPhotoId(row.diverPhotoPath)}`
          : null,
        row.diverPhotoSuppressed,
        row.email,
        row.phone,
        personRolesText(row.id),
        row.dateOfBirth,
        row.diveInsurance,
        row.emergencyContactName,
        row.emergencyContactPhone,
        row.spokenLanguages.length > 0 ? [...row.spokenLanguages].sort().join("; ") : null,
        row.crewPublicConsentAt,
        row.crewPublicName,
        row.publicStaffProfileEnabled,
        row.publicStaffProfile ? JSON.stringify(row.publicStaffProfile) : null,
        row.courtesyEmailOptOutAt,
        row.noCertificationDeclaredAt,
        row.noCertificationClearedAt,
        row.noCertificationClearedByPersonId,
        row.adultAttestedAt,
        row.adultAttestedByPersonId,
        row.drysuitExperienceSeenAt,
        row.drysuitExperienceSeenByPersonId,
        row.drysuitExperienceSeenNote,
        row.lastDiveOn,
        row.lastDiveReportedOn,
        row.origin,
        row.createdByBookingId,
        row.deletedAt,
        row.anonymizedAt,
        row.anonymizedByPersonId,
        row.mergedIntoPersonId,
        row.mergedAt,
        row.mergedByPersonId,
        row.createdAt,
      ]),
    note: EXPORT_FILE_NOTES["people.csv"],
  },
];
