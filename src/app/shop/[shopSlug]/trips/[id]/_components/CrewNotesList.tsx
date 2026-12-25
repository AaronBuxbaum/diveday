"use client";

import { INSET_NOTE_BOX, INSET_NOTE_CLASS } from "@/components/ui/card";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { CrewNotes } from "./trip-crew-notes";

const GAP_CLASS = `${INSET_NOTE_BOX} bg-warning-tint font-medium text-warning-strong`;

/** What this crew falls short of, the course's own rules first and then the shop's wishes. */
export function CrewNotesList({
  notes,
  needsInstructor,
  overRatio,
}: {
  notes: CrewNotes;
  /** The course has no instructor assigned, and none is booked aboard. */
  needsInstructor: boolean;
  overRatio: boolean;
}) {
  const t = useStaffTranslations();
  const advice = [notes.ratingLapsedNote, notes.underTargetNote, notes.languageGapNote];
  return (
    <>
      {needsInstructor ? (
        <p className={GAP_CLASS}>{t("trips.crew.courseNeedsInstructor")}</p>
      ) : null}
      {overRatio && notes.overRatioWarning ? (
        <p className={GAP_CLASS}>{notes.overRatioWarning}</p>
      ) : null}
      {advice.map((note) =>
        note ? (
          <p key={note} className={INSET_NOTE_CLASS}>
            {note}
          </p>
        ) : null,
      )}
    </>
  );
}
