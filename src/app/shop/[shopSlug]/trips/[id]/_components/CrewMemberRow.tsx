"use client";

import { DiveDayIcon } from "@/components/DiveDayIcon";
import { StoredPhoto } from "@/components/StoredPhoto";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { controlClass } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { TRIP_CREW_ROLES, type TripCrewRole } from "@/lib/crew-and-boats/crew-roles";

const ROLE_NAMES = {
  instructor: "trips.crew.roleInstructor",
  divemaster: "trips.crew.roleDivemaster",
  captain: "trips.crew.roleCaptain",
  crew: "trips.crew.roleCrew",
} as const satisfies Record<TripCrewRole, string>;

/** What stands between this person and this departure's hours. */
export type CrewStanding = {
  away: boolean;
  needsCover: boolean;
  emailFailed: boolean;
  /** Null when the shop has no shift schedule: no coverage badge is shown. */
  onShift: boolean | null;
  /** The other boats this person is on at the same hours. */
  clashes: readonly { otherTripId: string; otherTitle: string }[];
};

/** One person on this departure's crew: who, what is in their way, and their job aboard. */
export function CrewMemberRow({
  member,
  role,
  standing,
  onRole,
  onUnassign,
}: {
  member: { id: string; fullName: string; photoUrl?: string | null };
  role: TripCrewRole | null;
  standing: CrewStanding;
  onRole: (role: TripCrewRole | null) => void;
  onUnassign: () => void;
}) {
  const t = useStaffTranslations();
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {member.photoUrl ? (
            <StoredPhoto
              src={member.photoUrl}
              alt=""
              className="size-8 shrink-0 rounded-full"
              sizes="32px"
            />
          ) : null}
          <span className="font-medium">{member.fullName}</span>
          {standing.away ? (
            <span className="font-medium text-warning-strong">{t("trips.crew.awayWarning")}</span>
          ) : null}
          {standing.needsCover ? (
            <span className="font-medium text-warning-strong">{t("trips.crew.coverWarning")}</span>
          ) : null}
          {standing.onShift === null ? null : standing.onShift ? (
            <span className="sr-only">{t("trips.crew.onShift")}</span>
          ) : (
            <Badge tone="warning" size="sm">
              {t("trips.crew.notOnShift")}
            </Badge>
          )}
        </div>
        {standing.emailFailed ? (
          <span className="flex items-start gap-1 font-medium text-warning-strong">
            <DiveDayIcon name="warning" className="mt-0.5 size-3.5 shrink-0" />
            <span>{t("trips.crew.emailFailed")}</span>
          </span>
        ) : null}
        {standing.clashes.map((clash) => (
          <span
            key={clash.otherTripId}
            role="status"
            className="flex items-start gap-1 font-medium text-warning-strong"
          >
            <DiveDayIcon name="warning" className="mt-0.5 size-3.5 shrink-0" />
            <span>{t("trips.crew.clash", { departure: clash.otherTitle })}</span>
          </span>
        ))}
      </div>
      <span className="flex items-center gap-2">
        {/* This is the role for this departure; blank means
            unspecified. See ADR 20260803-per-trip-crew-role. */}
        <span className="w-44 shrink-0">
          <Select
            aria-label={t("trips.crew.roleAria", { name: member.fullName })}
            value={role ?? ""}
            onChange={(event) => {
              const next = event.currentTarget.value;
              onRole(TRIP_CREW_ROLES.find((known) => known === next) ?? null);
            }}
            // `md`, the height of the `icon` remove square beside
            // it: a row with a text control in it is an `md` row.
            className={controlClass}
          >
            <option value="">{t("trips.crew.roleUnspecified")}</option>
            {TRIP_CREW_ROLES.map((known) => (
              <option key={known} value={known}>
                {t(ROLE_NAMES[known])}
              </option>
            ))}
          </Select>
        </span>
        <TapButton
          onClick={onUnassign}
          className={buttonClass({ variant: "danger-ghost", size: "icon" })}
          aria-label={t("trips.crew.unassignAria", { name: member.fullName })}
        >
          <DiveDayIcon name="close" className="size-4" />
        </TapButton>
      </span>
    </li>
  );
}
