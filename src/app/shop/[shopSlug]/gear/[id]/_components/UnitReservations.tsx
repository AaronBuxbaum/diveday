import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import type { getGearItemDetail } from "@/db/gear/gear";
import { gearPhaseLabel, gearReturnOutcomeLabel } from "@/i18n/gear-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { reservationPhase } from "@/lib/gear/gear";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import {
  checkOutGearReservationAction,
  releaseGearReservationAction,
  returnGearReservationAction,
} from "../../actions";

type UnitDetail = NonNullable<Awaited<ReturnType<typeof getGearItemDetail>>>;
type Reservation = UnitDetail["reservations"][number];

function holderText(t: StaffTranslator, reservation: Reservation) {
  return reservation.tripTitle
    ? t("gear.returns.holderWithTrip", {
        name: reservation.personName,
        tripTitle: reservation.tripTitle,
      })
    : t("gear.returns.holder", { name: reservation.personName });
}

function windowText(t: StaffTranslator, locale: string, from: string, until: string) {
  return t("gear.unit.where.window", {
    from: formatCalendarDate(from, locale),
    until: formatCalendarDate(until, locale),
  });
}

export function OpenReservations({
  gearItemId,
  reservations,
  todayLocal,
  locale,
  t,
}: {
  gearItemId: string;
  reservations: Reservation[];
  todayLocal: string;
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <SectionCard padding="lg" title={t("gear.unit.where.title")}>
      <ul className="flex flex-col gap-3">
        {reservations.map((reservation) => {
          const phase = reservationPhase(reservation, todayLocal);
          return (
            <li
              key={reservation.reservationId}
              className="flex flex-wrap items-center gap-x-4 gap-y-2"
            >
              <div className="w-full min-w-0 sm:w-auto sm:flex-1">
                <p className="font-medium">{holderText(t, reservation)}</p>
                <p className="mt-0.5 text-sm text-muted">
                  {windowText(t, locale, reservation.reservedFrom, reservation.reservedUntil)}
                </p>
              </div>
              <Badge tone={phase === "overdue" ? "warning" : "neutral"} size="sm">
                {gearPhaseLabel(t, phase)}
              </Badge>
              <div className="flex gap-2">
                {reservation.checkedOutAt === null ? (
                  <>
                    <ReservationAct
                      action={checkOutGearReservationAction}
                      gearItemId={gearItemId}
                      reservationId={reservation.reservationId}
                      label={t("gear.returns.checkOut")}
                      pendingLabel={t("gear.returns.checkingOut")}
                    />
                    <ReservationAct
                      action={releaseGearReservationAction}
                      gearItemId={gearItemId}
                      reservationId={reservation.reservationId}
                      label={t("gear.unit.where.release")}
                      pendingLabel={t("gear.unit.where.releasing")}
                      variant="ghost"
                    />
                  </>
                ) : (
                  <ReservationAct
                    action={returnGearReservationAction}
                    gearItemId={gearItemId}
                    reservationId={reservation.reservationId}
                    label={t("gear.returns.markReturned")}
                    pendingLabel={t("gear.returns.returning")}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}

function ReservationAct({
  action,
  gearItemId,
  reservationId,
  label,
  pendingLabel,
  variant = "secondary",
}: {
  action: (formData: FormData) => Promise<void>;
  gearItemId: string;
  reservationId: string;
  label: string;
  pendingLabel: string;
  variant?: "secondary" | "ghost";
}) {
  return (
    <form action={action}>
      <input type="hidden" name="gearItemId" value={gearItemId} />
      <input type="hidden" name="reservationId" value={reservationId} />
      <SubmitButton pendingLabel={pendingLabel} className={buttonClass({ variant, size: "sm" })}>
        {label}
      </SubmitButton>
    </form>
  );
}

export function RentalRecord({
  settled,
  priorAssignments,
  locale,
  t,
}: {
  settled: Reservation[];
  priorAssignments: UnitDetail["priorAssignments"];
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <SectionCard padding="none" title={t("gear.unit.rentals.title")}>
      <ul className="divide-y divide-border">
        {settled.map((reservation) => (
          <li key={reservation.reservationId} className="px-4 py-3 sm:px-5">
            <p className="text-sm font-medium">{holderText(t, reservation)}</p>
            <p className="mt-0.5 text-sm text-muted">
              {windowText(t, locale, reservation.reservedFrom, reservation.reservedUntil)}
            </p>
            {reservation.returnOutcome ? (
              <p
                className={`mt-1 text-sm ${
                  reservation.returnOutcome === "service_concern"
                    ? "text-warning-strong"
                    : "text-muted"
                }`}
              >
                {gearReturnOutcomeLabel(t, reservation.returnOutcome)}
                {reservation.returnNote ? ` · ${reservation.returnNote}` : ""}
              </p>
            ) : null}
          </li>
        ))}
        {priorAssignments.map((assignment) => (
          <li key={assignment.id} className="px-4 py-3 sm:px-5">
            <p className="text-sm font-medium">
              {t("gear.unit.rentals.importedAssignment", { name: assignment.personName })}
            </p>
            <p className="mt-0.5 text-sm text-muted">
              {windowText(t, locale, assignment.assignedFrom, assignment.assignedUntil)}
              {assignment.statusLabel ? ` · ${assignment.statusLabel}` : ""}
            </p>
            {assignment.note ? (
              <p className="mt-0.5 text-xs text-muted">{assignment.note}</p>
            ) : null}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
