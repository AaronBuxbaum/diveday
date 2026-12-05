import Link from "next/link";
import { PrivateNoteForm } from "@/components/PrivateNoteForm";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { FieldActions } from "@/components/ui/form";
import { InsetGroup } from "@/components/ui/ledger";
import type { listDiverRecordNotes } from "@/db/platform/operations";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatDateTimeTz } from "@/lib/time/format";
import { addDiverNoteAction, deleteDiverNoteAction } from "../note-actions";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";
import { DiverFormStatus, type DiverNotice } from "./NoticeBanner";

type DiverRecordNote = Awaited<ReturnType<typeof listDiverRecordNotes>>[number];

/**
 * **Notes — the shop's own context about this diver**, in the file's inset
 * group rather than a stack of sunken cards (ADR 20260827-people-not-lists:
 * "Notes stay a quiet group").
 *
 * The one sentence that survives the copy pass is the one carrying a
 * consequence the surface cannot show: what is typed here reaches the crew on
 * the boat manifest. A note that arrived *with* a booking is the trip's, not
 * the record's, and cannot be deleted from here — its row says which departure
 * it came from instead.
 */
export function DiverNotesSection({
  notes,
  shopSlug,
  personId,
  locale,
  timezone,
  t,
  status,
}: {
  notes: DiverRecordNote[];
  shopSlug: string;
  personId: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
  status?: DiverNotice;
}) {
  const noteSummary =
    notes.length > 0
      ? t("divers.file.noteCount", { count: notes.length })
      : t("divers.file.noneOnFile");

  return (
    <DiverFileGroupDisclosure
      id="notes"
      label={t("divers.notes.heading")}
      summary={noteSummary}
      // Notes a colleague wrote are content, not a form, and the crew reads
      // them off the manifest — so a record that has them opens on them. A
      // record that has none opens on an empty box asking to be filled, which
      // is the thing the door exists to keep shut.
      open={Boolean(status) || notes.length > 0}
    >
      <InsetGroup>
        {notes.map(({ note, authorName, tripId, tripTitle, tripStartsAt }) => (
          <div key={note.id} className="flex items-start justify-between gap-3 px-5 py-4 sm:px-6">
            <div className="min-w-0">
              <p className="whitespace-pre-wrap">{note.body}</p>
              <p className="mt-1 text-sm text-muted">
                {t("divers.notes.writtenBy", {
                  name: authorName,
                  date: formatDateTimeTz(note.createdAt, locale, timezone),
                })}
              </p>
              {/* The shared link floor: 14px of text was a 20px target on one
                  line and 40px on two. The 44px box is also the room above it
                  that an `mt-1` used to stand in for. */}
              {tripId && tripTitle && tripStartsAt ? (
                <Link
                  href={`/shop/${shopSlug}/trips/${tripId}`}
                  className={`${tapTargetLinkClass} text-sm text-primary hover:underline`}
                >
                  {t("divers.notes.fromTrip", {
                    trip: tripTitle,
                    date: formatDateTimeTz(tripStartsAt, locale, timezone),
                  })}
                </Link>
              ) : null}
            </div>
            {note.bookingId === null ? (
              <form
                action={deleteDiverNoteAction.bind(null, shopSlug, personId)}
                className="shrink-0"
              >
                <input type="hidden" name="noteId" value={note.id} />
                <SubmitButton
                  pendingLabel={t("words.busy.deleting")}
                  className={buttonClass({ variant: "danger-ghost", size: "sm", busy: true })}
                >
                  {t("divers.notes.delete")}
                </SubmitButton>
              </form>
            ) : null}
          </div>
        ))}
        <div className="px-5 py-4 sm:px-6">
          {/* Above the box, where it is read before typing: who sees a note is
              the one thing worth knowing before you write one. */}
          <p className="mb-3 text-sm text-muted">{t("divers.notes.description")}</p>
          <PrivateNoteForm
            action={addDiverNoteAction.bind(null, shopSlug, personId)}
            resetKey={notes.length}
            copy={{
              label: t("divers.notes.addLabel"),
              placeholder: t("divers.notes.placeholder"),
              add: t("divers.notes.add"),
              adding: t("words.busy.adding"),
            }}
          />
          {status ? (
            <FieldActions>
              <DiverFormStatus status={status} />
            </FieldActions>
          ) : null}
        </div>
      </InsetGroup>
    </DiverFileGroupDisclosure>
  );
}
