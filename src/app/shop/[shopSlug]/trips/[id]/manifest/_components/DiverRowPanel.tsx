import Link from "next/link";
import { MedicalAlertReader } from "@/app/shop/[shopSlug]/_components/MedicalAlertReader";
import { PrivateNoteForm } from "@/components/PrivateNoteForm";
import { Badge } from "@/components/ui/badge";
import { StatusMark } from "@/components/ui/StatusMark";
import { presenceText } from "@/i18n/presence-labels";
import type { TripManifest } from "@/lib/boarding/manifest-types";
import { isDiver } from "@/lib/bookings/participant-types";
import { shopPath } from "@/lib/platform/staff-notices";
import { DiveParticipationControl } from "./DiveParticipationControl";
import { DiverFacts, diverBlockerText } from "./DiverFacts";
import type { DiverRollCallContext } from "./diver-roll-call-context";
import type { DiverRowState } from "./diver-row-state";
import { medicalAlertView } from "./medical-alert-view";
import { ROW_DISCLOSURE_PANEL_CLASS } from "./roll-call-rows";
import { type ManifestNote, StaffNotes } from "./StaffNotes";

/** Everything the page knows about one diver beyond their status: the dock's blockers and their fix, contact, gear and notes. */
export function DiverRowPanel({
  context,
  diver,
  state,
  bookingNotes,
}: {
  context: DiverRollCallContext;
  diver: TripManifest["divers"][number];
  state: DiverRowState;
  bookingNotes: ReadonlyArray<ManifestNote>;
}) {
  const {
    shopSlug,
    tripId,
    locale,
    timezone,
    addPrivateNoteAction,
    rollCallClosed,
    showMedicalAlert,
    emergencyShowMedicalAlert,
    emergencyText,
    t,
  } = context;
  const { blockedAtDock, capsuleKind, medicalHoldInPanel } = state;
  return (
    <div>
      {/* Blockers, and their one fix, at the dock only. After a
        dive readiness gates nothing — the diver is already
        aboard — so a red list here would be worrying about a
        paperwork state at the checkpoint where the only thing
        that matters is bodies (decision 4). The count panel
        says nothing about it either, for the same reason. */}
      {blockedAtDock ? (
        <>
          <ul className="flex flex-col gap-1 text-base text-danger">
            {/* Keyed on the sentence, not the code: a trip
              requiring two specialties yields two blockers with
              one code and different params. */}
            {diver.readiness.blockers.map((blocker) => {
              const text = diverBlockerText(t, diver, blocker);
              return <li key={text}>• {text}</li>;
            })}
          </ul>
          {/* The Guests ledger groups its blocked divers under
            "Still to clear" at the top of the list (ADR
            20260827-the-departure-is-two-working-surfaces,
            slice 5d), so the anchor alone lands the captain on
            this diver's row with the group band saying why —
            the `?rf=blocked` filter this link used to carry is
            retired with the chips. */}
          <Link
            href={`/shop/${shopSlug}/trips/${tripId}#booking-${diver.bookingId}`}
            className="mt-2 inline-flex min-h-11 items-center text-base font-semibold text-primary hover:underline"
          >
            {t("manifest.resolveBlockersLink")}
          </Link>
          {/* **Even by ink, not by box** (pixel-craft class
            4). The link above is a 44px target round a 24px
            line, so about 15px of its box is already air under
            its words; a `my-3` rule added 12px more, 27px of
            ink to rule against 18 from the rule to the next
            line. The link's own air is the space above, so
            the rule's margin is below only. */}
          <hr className="mt-0 mb-3 border-border" />
        </>
      ) : null}
      {/* **A medical hold the capsule lost**: after a dive, a
        diver boarded over a medical blocker whose row went to a
        louder fact keeps the blocker's sentence here. Warning tone
        like the capsule it would have worn — the red is the dock's
        and the alarm's, and after a dive readiness gates nothing. */}
      {medicalHoldInPanel ? (
        <ul className="mb-3 flex flex-col gap-1 rounded-lg bg-warning-tint px-3 py-2 text-base text-warning-strong">
          {diver.readiness.blockers
            .filter((blocker) => blocker.code === medicalHoldInPanel)
            .map((blocker) => {
              const text = diverBlockerText(t, diver, blocker);
              return (
                <li key={text} className="flex gap-2">
                  <StatusMark variant="warning" size="md" />
                  <span>{text}</span>
                </li>
              );
            })}
        </ul>
      ) : null}
      {/* **The diver's medical alert for the crew** (H-20261023-medical-alert-for-the),
        above the contact facts it sits beside in an emergency: the words
        behind a recorded tap for the owner, a manager and crew a manager put
        on this departure, and for anyone else who can read them and whom to
        ask. Never on a held seat. */}
      {diver.medicalAlert && !diver.identityWithheld ? (
        <section className="mb-3 flex flex-col gap-2 rounded-lg bg-primary-tint px-3 py-2">
          <h3 className="text-base font-semibold text-primary">
            {t("manifest.medicalAlertHeading")}
          </h3>
          <MedicalAlertReader
            {...medicalAlertView({
              show: showMedicalAlert?.(diver.bookingId),
              emergencyShow: emergencyShowMedicalAlert?.(diver.bookingId),
              tripId,
              bookingId: diver.bookingId,
              t,
            })}
          />
        </section>
      ) : null}
      <DiverFacts
        diver={diver}
        locale={locale}
        timezone={timezone}
        columns={1}
        contactClassName={ROW_DISCLOSURE_PANEL_CLASS}
        textDraft={emergencyText}
        waiverHref={(record) =>
          shopPath(shopSlug, "divers", record.personId, "waivers", record.recordId)
        }
        t={t}
      />
      {/* The facts the row's one capsule could not carry — who
        this diver is paired with, the counter's arrival, the age
        the crew is entitled to know. Quiet, in words, one tap
        away: a team label is not an exception, so it does not
        earn the row's single capsule, but "who am I supposed to
        be with?" is a question asked at the rail and the answer
        has to be on the screen as well as on paper.

        `empty:hidden` because every item is conditional: a
        diver with neither rendered the list empty, and its
        `mt-3` stood on the note form's, 24px where the panel's
        blocks sit 12 apart (pixel-craft class 4). */}
      <ul className="mt-3 flex flex-wrap gap-2 empty:hidden">
        {diver.checkedIn ? (
          <li>
            <Badge tone="neutral">{presenceText(t, "arrived")}</Badge>
          </li>
        ) : null}
        {/* **The minor flag**, when something louder took the row's one
          capsule. A blocked diver and a split team are exactly the cases
          where a 13-year-old is most likely to be on the row that lost it,
          and the captain reading the boarding list has no other way to know
          a booked diver is 12 (H-20260730-minimum-age-gate-data). Gated on which capsule the row
          actually rendered, never on `minor` itself (dive-domain review,
          slice 5a). An adult's age is in the subtitle, so the lone "Age 27"
          chip is gone (B08). */}
        {diver.minor && diver.age !== null && diver.age !== undefined && capsuleKind !== "minor" ? (
          <li>
            <Badge tone="warning" tabularNums>
              {t("manifest.minorAge", { age: diver.age })}
            </Badge>
          </li>
        ) : null}
      </ul>
      {/* **Dived or sat out**, for the dive this count follows:
        a note beside the count, never part of it. Not at the dock, not on
        paper, not for a rider or snorkeler, and not on a closed cancelled
        departure. */}
      {context.diveParticipation && !rollCallClosed && isDiver(diver.participantType) ? (
        <DiveParticipationControl
          bookingId={diver.bookingId}
          participation={context.diveParticipation.bySeat(diver.bookingId)}
          action={context.diveParticipation.action}
          copy={{
            label: t("manifest.participation.label", {
              number: context.diveParticipation.diveNumber,
            }),
            dived: t("manifest.participation.dived"),
            satOut: t("manifest.participation.satOut"),
            error: t("manifest.participation.error"),
          }}
        />
      ) : null}
      <StaffNotes notes={bookingNotes} locale={locale} timezone={timezone} t={t} />
      {/* Never on paper, like the notes above it: this panel is the
        screen's, and the Boat tab prints its sheet instead (security
        review, slice 5a). */}
      <div className="mt-3">
        <PrivateNoteForm
          action={addPrivateNoteAction}
          hiddenFields={{ bookingId: diver.bookingId }}
          resetKey={bookingNotes.filter((note) => note.scope === "booking").length}
          rows={2}
          copy={{
            label: t("trips.roster.addNoteLabel"),
            placeholder: t("trips.roster.addNotePlaceholder"),
            add: t("trips.roster.addPrivateNote"),
            adding: t("words.busy.adding"),
          }}
        />
      </div>
    </div>
  );
}
