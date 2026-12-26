"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { EmptyState } from "@/components/EmptyState";
import { buttonClass } from "@/components/ui/button";
import { controlClass, FormStatus } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { TripCrewChange } from "@/db/trips/trips";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { mayCrew } from "@/lib/accounts/authz";
import type { TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { CrewMemberRow } from "./CrewMemberRow";
import { CrewNotesList } from "./CrewNotesList";
import type { CrewNotes } from "./trip-crew-notes";
import type { StaffList } from "./types";
import { useCrewRoster } from "./use-crew-roster";

/** Day-of crew editing for one trip. */
export function CrewSection(props: ComponentProps<typeof TripCrewSection>) {
  return <TripCrewSection key={props.tripId} {...props} />;
}

function TripCrewSection({
  tripId,
  staff,
  crewIds,
  crewRoles,
  onShiftIds,
  awayPersonIds = [],
  coverPersonIds = [],
  emailFailedPersonIds = [],
  clashes = [],
  crewGapCode,
  bookingInstructorPresent = false,
  shopSlug,
  updateCrewAction,
  crewSchedule,
  notes,
}: {
  tripId: string;
  staff: StaffList;
  crewIds: string[];
  /** Each assigned person's current `trip_assignments.trip_role`, or null. */
  crewRoles: Record<string, TripCrewRole | null>;
  /**
   * Assigned people with a staff shift overlapping this trip, or `null` when the shop has no shift
   * schedule; null means no coverage badge is shown.
   */
  onShiftIds: string[] | null;
  awayPersonIds?: readonly string[];
  coverPersonIds?: readonly string[];
  emailFailedPersonIds?: readonly string[];
  /**
   * Assigned people also scheduled on another overlapping departure (`crewClashes`,
   * `src/db/trips/trips-crew.ts`).
   */
  clashes?: readonly { personId: string; otherTripId: string; otherTitle: string }[];
  crewGapCode: "none" | "no_instructor" | "over_ratio";
  /** The separate roster claim used by the booking gate. */
  bookingInstructorPresent?: boolean;
  shopSlug: string;
  /**
   * `refusal` is the reason the write gives when it turned the change down (`TripCrewOutcome`,
   * src/db/trips/trips-crew.ts).
   */
  updateCrewAction: (crew: {
    tripId: string;
    change: TripCrewChange;
  }) => Promise<{ ok: boolean; refusal?: "crew_clash" | "refused" }>;
  /** The shop keeps a crew schedule, so there is a week to go to. */
  crewSchedule: boolean;
  /** The departure's advisory sentences, each null when it has nothing to say. */
  notes: CrewNotes;
}) {
  const t = useStaffTranslations();
  const {
    availableStaff,
    crew,
    roles,
    assignRefusal,
    hydrated,
    handleAssign,
    handleRole,
    handleUnassign,
  } = useCrewRoster({ tripId, staff, crewIds, crewRoles, updateCrewAction });
  const onShift = onShiftIds === null ? null : new Set(onShiftIds);
  const away = new Set(awayPersonIds);
  const assignable = availableStaff.filter(
    (entry) => mayCrew(entry.roles) && !crew.some((member) => member.id === entry.id),
  );

  return (
    /* The About row is the disclosure control; this section uses its text as
       the accessible name and keeps the crew anchor clear of the sticky header. */
    <section
      id="crew"
      aria-label={t("trips.crew.heading")}
      className="flex flex-col gap-3 pt-1 scroll-mt-24"
    >
      <CrewNotesList
        notes={notes}
        needsInstructor={crewGapCode === "no_instructor" && !bookingInstructorPresent}
        overRatio={crewGapCode === "over_ratio"}
      />

      {staff.length === 0 ? (
        // Use the shared empty-section treatment inside the About card.
        <EmptyState title={t("trips.crew.noCrew")} nested />
      ) : (
        <div className="flex flex-col gap-3">
          {assignable.length > 0 ? (
            // The placeholder is visible text; aria-label supplies the accessible name.
            <div className="sm:w-fit">
              <Select
                aria-label={t("trips.crew.assignLabel")}
                defaultValue=""
                data-hydrated={hydrated ? "true" : "false"}
                onChange={(event) => {
                  const personId = event.currentTarget.value;
                  event.currentTarget.value = "";
                  void handleAssign(personId);
                }}
                className={controlClass}
              >
                <option value="">{t("trips.crew.assignOption")}</option>
                {assignable.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.fullName}
                    {away.has(entry.id) ? ` — ${t("trips.crew.awayWarning")}` : ""}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}

          {crew.length === 0 ? (
            // Keep the shared empty-section grammar; this inline state needs
            // no icon and stays nested in the Crew card.
            <EmptyState title={t("trips.crew.notAssignedYet")} icon={false} nested />
          ) : (
            // The roster is inset within the Crew card.
            <ul className="divide-y divide-border rounded-inset bg-surface-sunken">
              {crew.map((entry) => (
                <CrewMemberRow
                  key={entry.id}
                  member={entry}
                  role={roles[entry.id] ?? null}
                  standing={{
                    away: away.has(entry.id),
                    needsCover: coverPersonIds.includes(entry.id),
                    emailFailed: emailFailedPersonIds.includes(entry.id),
                    onShift: onShift === null ? null : onShift.has(entry.id),
                    clashes: clashes.filter((clash) => clash.personId === entry.id),
                  }}
                  onRole={(role) => void handleRole(entry.id, role)}
                  onUnassign={() => void handleUnassign(entry.id)}
                />
              ))}
            </ul>
          )}
          <FormStatus tone="danger">
            {assignRefusal === null
              ? null
              : assignRefusal.code === "crew_clash"
                ? t("trips.crew.assignClash", { name: assignRefusal.name })
                : t("trips.crew.assignFailed")}
          </FormStatus>
        </div>
      )}
      {crewSchedule ? (
        <Link
          href={`/shop/${shopSlug}/staffing`}
          className={buttonClass({
            variant: "link",
            size: "sm",
            flush: true,
            className: "self-start",
          })}
        >
          {t("trips.crew.manageShifts")}
        </Link>
      ) : null}
    </section>
  );
}
