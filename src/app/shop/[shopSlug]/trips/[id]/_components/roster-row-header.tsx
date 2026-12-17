import Link from "next/link";
import { Children } from "react";
import { PersonAvatar } from "@/components/PersonAvatar";
import { Badge } from "@/components/ui/badge";
import { birthdayCalloutText } from "@/i18n/birthday-labels";
import { staffParticipantTypeLabel, staffSeatTypeNote } from "@/i18n/participant-labels";
import { presenceText } from "@/i18n/presence-labels";
import { readinessStatusText, readinessStatusTone } from "@/i18n/readiness-labels";
import { isDiver } from "@/lib/bookings/participant-types";
import { diverPhotoDisplayPath } from "@/lib/people/person-photo";

import type { RosterSeat } from "./roster-seat";

/** The name line: who sits here, and the capsules and chips beside the name. */
/**
 * What `rowHeader` reads, and from which builder: the name line reads the seat's own facts and nothing a builder before it drew. A test
 * builds this without running the chain.
 */
export type RowHeaderInput = Pick<
  RosterSeat,
  | "booking"
  | "checkedIn"
  | "person"
  | "t"
  | "shopSlug"
  | "materialsPending"
  | "readiness"
  | "age"
  | "minor"
  | "birthday"
  | "notes"
  | "depthShared"
  | "arrivalControl"
  | "holdOpen"
  | "identityUnconfirmed"
  | "record"
>;

export function rowHeader(seat: RowHeaderInput, { omitName = false }: { omitName?: boolean } = {}) {
  const {
    booking,
    checkedIn,
    person,
    t,
    shopSlug,
    materialsPending,
    readiness,
    age,
    minor,
    birthday,
    notes,
    depthShared,
    arrivalControl,
    holdOpen,
    identityUnconfirmed,
    record,
  } = seat;
  const headerLeft = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      {omitName ? null : (
        <PersonAvatar
          name={person.fullName}
          photoPath={identityUnconfirmed ? null : diverPhotoDisplayPath(person)}
          size="sm"
        />
      )}
      {omitName ? null : (
        <Link
          href={`/shop/${shopSlug}/divers/${person.id}`}
          className="inline-flex min-h-11 items-center font-semibold leading-tight text-base text-foreground hover:text-primary hover:underline"
        >
          {person.fullName}
        </Link>
      )}
      {/* What this person is doing aboard, in words, when it is not diving
          (ADR 20261007-participant-types). A diver carries no capsule: the
          roster is a dive roster, and the exception is what the crew is
          told. Never a filter: a rider is on this list like everyone. A seat
          whose type moved since it was sold is said in warning tone: the type
          change is the one door that clears a card check without a card,
          and the crew should see it was used. */}
      {staffSeatTypeNote(t, booking) ? (
        <Badge tone="warning" size="sm" toneMark={false}>
          {staffSeatTypeNote(t, booking)}
        </Badge>
      ) : !isDiver(booking.participantType) && booking.participantType ? (
        <Badge tone="neutral" size="sm" toneMark={false}>
          {staffParticipantTypeLabel(t, booking.participantType)}
        </Badge>
      ) : null}
      {/* Text, never colour alone — this is read in sunlight on a moving
          boat (design/principles.md #2). A minor is the exception the crew
          is being told about, and how old the minor is changes what the
          crew does about it — the manifest's own "Minor · age N" capsule,
          the same fact in the same words on both surfaces (H-20260730-minimum-age-gate-data). No tone
          mark: the word is the fact, and this surface draws its marks
          rather than typing them (slice 5d / decision 5). */}
      {minor && age !== null ? (
        <Badge tone="warning" size="sm" tabularNums toneMark={false}>
          {t("manifest.minorAge", { age })}
        </Badge>
      ) : null}
      {birthday ? (
        <Badge tone="primary" size="sm">
          {birthdayCalloutText(t, birthday)}
        </Badge>
      ) : null}
    </div>
  );
  // The name line's trailing capsules, as a list rather than a fragment so the slot can tell when
  // it has nothing to hold.
  const headerBadges = Children.toArray([
    // The group band already says what the rows beneath it share, so a capsule here marks only this
    // diver's own exceptional state — the word, never an emoji mark (readiness vocabulary:
    // src/i18n/readiness-labels.ts; "blocked is always danger").
    !record && readiness && readiness.status !== "ready" ? (
      <Badge
        key="readiness"
        tone={readinessStatusTone(readiness.status)}
        toneMark={false}
        size="lg"
        className="sm:order-last"
      >
        {readinessStatusText(t, readiness.status)}
      </Badge>
    ) : null,
    // A note nobody knows exists was never written: the one-line row still
    // says there are notes to read.
    !holdOpen && notes.length > 0 ? (
      <span key="notes" className="text-sm text-muted">
        {t("trips.roster.noteCount", { count: notes.length })}
      </span>
    ) : null,
    // Arrived at the counter — display only, the same capsule the manifest shows.
    checkedIn && !arrivalControl && !record ? (
      <Badge key="checked-in" tone="neutral">
        {presenceText(t, "arrived")}
      </Badge>
    ) : null,
    // The boat-wide advisory's mark on this diver — the group's shared
    // line above carries the sentence once.
    depthShared && !record ? (
      <Badge key="depth" tone="warning" size="sm">
        {t("trips.roster.depthChip")}
      </Badge>
    ) : null,
    // Neutral, not warning: unfinished homework is the instructor's to chase,
    // and it must never read as a reason this student cannot board.
    materialsPending ? (
      <Badge key="materials" tone="neutral" size="sm" toneMark={false}>
        {t("trips.roster.materialsPending")}
      </Badge>
    ) : null,
  ]);
  return { headerLeft, headerBadges };
}
