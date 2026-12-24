import Link from "next/link";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { gearItemKindLabel } from "@/i18n/gear-labels";
import { rentalFitLineText } from "@/i18n/rental-labels";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatCalendarDate } from "@/lib/time/calendar-date";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { nitroxTanksApproved } from "@/lib/trips/dive-prep";
import {
  checkOutTripGearSetAction,
  releaseGearUnitAction,
  returnTripGearSetAction,
} from "../actions";
import { FoldBelowLg } from "./FoldBelowLg";
import { GearReturnPane } from "./GearReturnPane";
import {
  assignmentRowIsSettled,
  careLine,
  kitGridClass,
  kitLineSettledClass,
  suitMismatchLine,
} from "./prep-lines";
import type { PrepView } from "./prep-view";
import { WantedPiece } from "./WantedPiece";

type AssignmentRowView = PrepView["prep"]["assignmentRows"][number];

export function AssignmentRow({ view, row }: { view: PrepView; row: AssignmentRowView }) {
  const { t, locale, shopSlug, tripId, cancelled, home } = view;
  const { diver, assigned, wanted, needsStaffFit, handedOver, counterHeld } = row;
  return (
    <li className="px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <p className="font-medium">{diver.fullName}</p>
        <div className="flex items-center gap-x-1">
          {assigned.length > 0 ? (
            <Link
              href={`${shopPath(shopSlug, "trips", tripId, "prep")}?diver=${diver.bookingId}`}
              className={buttonClass({
                variant: "ghost",
                size: "sm",
                flush: true,
                className: "-my-2.5 focus-visible:focus-ring-inset",
              })}
            >
              {t("gear.prep.ticketDoor")}
            </Link>
          ) : null}
          {assigned.length > 0 && !handedOver && !home ? (
            <form action={checkOutTripGearSetAction} className="-my-2">
              <input type="hidden" name="tripId" value={tripId} />
              <input type="hidden" name="bookingId" value={diver.bookingId} />
              <SubmitButton
                pendingLabel={t("gear.prep.handingOver")}
                className={buttonClass({ variant: "secondary", size: "sm" })}
              >
                {t("gear.prep.handOver")}
              </SubmitButton>
            </form>
          ) : null}
        </div>
      </div>
      <FoldBelowLg
        summary={
          assignmentRowIsSettled(t, {
            assigned,
            wanted,
            needsStaffFit,
            handedOver,
            counterHeld,
          })
            ? t("gear.prep.allAssigned", { count: assigned.length })
            : null
        }
      >
        {needsStaffFit ? (
          <p className="mt-1 text-sm font-medium text-warning-strong">
            {rentalFitLineText(t, locale, {
              state: "needs_staff_fit",
              note: needsStaffFit.note,
            })}
          </p>
        ) : null}
        {counterHeld.length > 0 ? (
          <p className="mt-1 text-sm text-warning-strong">
            {counterHeldLine(t, locale, counterHeld)}
          </p>
        ) : null}
        <dl className={kitGridClass}>
          {assigned.map((assignment) => (
            <AssignedUnitRow key={assignment.reservationId} view={view} assignment={assignment} />
          ))}
          {!home && assigned.some((assignment) => assignment.checkedOutAt !== null) ? (
            <GearReturnPane
              fields={{ tripId, bookingId: diver.bookingId }}
              action={returnTripGearSetAction}
              returning="set"
              bench={{
                units: assigned
                  .filter((assignment) => assignment.checkedOutAt !== null)
                  .map((assignment) => ({
                    id: assignment.gearItemId,
                    label: assignment.label,
                  })),
              }}
            />
          ) : null}
          {cancelled
            ? null
            : wanted.map((item) => (
                <WantedPiece
                  key={item.kind}
                  view={view}
                  bookingId={diver.bookingId}
                  wantsNitrox={nitroxTanksApproved(diver)}
                  item={item}
                />
              ))}
        </dl>
      </FoldBelowLg>
    </li>
  );
}

type AssignedUnit = AssignmentRowView["assigned"][number];

function AssignedUnitRow({ view, assignment }: { view: PrepView; assignment: AssignedUnit }) {
  const { prep, t, tripId } = view;
  return (
    <div className={kitLineSettledClass}>
      <AssignedUnitTerm t={t} assignment={assignment} />
      <dd className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <AssignedUnitWords
          t={t}
          assignment={assignment}
          wetsuitThicknessMm={prep.trip.wetsuitThicknessMm}
        />
        {assignment.checkedOutAt ? (
          <span className="text-muted">{t("gear.prep.outLabel")}</span>
        ) : (
          <form action={releaseGearUnitAction}>
            <input type="hidden" name="tripId" value={tripId} />
            <input type="hidden" name="reservationId" value={assignment.reservationId} />
            <SubmitButton
              pendingLabel={t("gear.unit.where.releasing")}
              className={buttonClass({ variant: "ghost", size: "sm" })}
            >
              {t("gear.unit.where.release")}
            </SubmitButton>
          </form>
        )}
      </dd>
    </div>
  );
}

/** "BCD · L": the piece an assigned unit fills. */
export function AssignedUnitTerm({
  t,
  assignment,
}: {
  t: PrepView["t"];
  assignment: AssignedUnit;
}) {
  return (
    <dt className="text-muted">
      {assignment.size
        ? t("gear.prep.kindWithSize", {
            kindLabel: gearItemKindLabel(t, assignment.kind),
            size: assignment.size,
          })
        : gearItemKindLabel(t, assignment.kind)}
    </dt>
  );
}

/** The unit's tag and the two warnings it can carry, the same on screen and paper. */
export function AssignedUnitWords({
  t,
  assignment,
  wetsuitThicknessMm,
}: {
  t: PrepView["t"];
  assignment: AssignedUnit;
  wetsuitThicknessMm: PrepView["prep"]["trip"]["wetsuitThicknessMm"];
}) {
  const care = careLine(t, assignment);
  const mismatch = suitMismatchLine(t, assignment, wetsuitThicknessMm);
  return (
    <>
      <span className="font-mono font-medium">{assignment.label}</span>
      {care ? <span className="font-medium text-warning-strong">{care}</span> : null}
      {mismatch ? <span className="font-medium text-warning-strong">{mismatch}</span> : null}
    </>
  );
}

/** "Already has BCD #2 from the counter until Oct 26", one line for every held unit. */
export function counterHeldLine(
  t: PrepView["t"],
  locale: string,
  counterHeld: PrepView["prep"]["assignmentRows"][number]["counterHeld"],
) {
  return t("counterRentals.trip.held", {
    units: cachedListFormat(locale, {
      style: "long",
      type: "conjunction",
    }).format(counterHeld.map((held) => held.label)),
    date: formatCalendarDate(
      counterHeld
        .map((held) => held.until)
        .sort()
        .at(-1) ?? "",
      locale,
    ),
  });
}
