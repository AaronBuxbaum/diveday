import Image from "next/image";
import { AssistFillButton } from "@/components/assists/AssistFillButton";
import { ImageUploadTile } from "@/components/ImageUploadTile";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass } from "@/components/ui/card";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { Field, FormStatus, textareaClassFor } from "@/components/ui/form";
import { GroupLabel } from "@/components/ui/group-label";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { ledgerKindColumnClass } from "@/components/ui/ledger";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { MAX_IMAGE_MB } from "@/lib/platform/image-limits";
import { RecapSendControl } from "./RecapSendControl";

/** Thumbnails, not panels: a recap's photos are checked at a glance, not studied. */
const RECAP_GALLERY_CLASS = "mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6";

/** Everything `RecapNoteEditor` draws, assembled once by its caller and handed over as one object. */
export type RecapNoteEditorContext = {
  action: (formData: FormData) => void;
  shoutout: string | null;
  /** True right after this row's own save, which is also what holds it open. */
  saved: boolean;
  t: StaffTranslator;
  photos?: {
    id: string;
    imageUrl: string;
    caption: string | null;
    diverName: string;
    bookingId: string;
    /** Shared by its diver with everyone on the boat (H-20261014-share-photo-with-boat); deleting it removes it from every recap. */
    sharedWithBoat?: boolean;
  }[];
  deletePhotoAction?: (formData: FormData) => void;
  crewPhotos?: {
    id: string;
    imageUrl: string;
  }[];
  /** Unique when several returned departures render their own upload form. */
  crewPhotoInputId?: string;
  uploadCrewPhotoAction?: (formData: FormData) => void;
  deleteCrewPhotoAction?: (formData: FormData) => void;
  /** Whether the shop takes recap photos (Features). */
  photosOn?: boolean;
  tripId?: string;
  recapSendAction?: (formData: FormData) => void;
  toggleRecapAutoSendPauseAction?: (formData: FormData) => void;
  recapAutoSendAt?: Date | null;
  recapAutoSendAtLabel?: string;
  recapAutoSendPaused?: boolean;
  recapFailed?: boolean;
  recapNowMs?: number;
  recapSentAt?: Date | null;
  recapSentAtLabel?: string;
  recapStatusSummary?: string;
  /** Claude's draft of the highlight from the logged sightings; absent while dark. */
  draftShoutout?: (form: Record<string, string>) => Promise<Record<string, string> | null>;
};

/**
 * The crew's post-trip note, written where the crew is standing when they still
 * remember the day: the shop home's evening reading, on the settled station of
 * the departure it belongs to (ADR 20260827-clearwater-surface-language,
 * decision 4 — the close-out page it used to live on folded into the home).
 *
 * The note rides out on every diver's recap, which the dedicated hourly scan
 * sends no earlier than four hours after the trip ends (`sendDueRecaps`,
 * src/features/after-the-dive/recap/store.ts) — so the evening the boat came back is both the last moment
 * to add one and the only moment anyone can still name the highlight. It used
 * to live only on the trip's setup page and only *before* the trip, which is to
 * say it asked for the highlight of a day that had not happened.
 *
 * Deliberately a `<details>` rather than an always-open box: the spine is a
 * reconciliation ("did everyone come home?") and a column of open textareas
 * would bury the head counts. The note as written is the summary, so a station
 * that already has one says so without opening.
 *
 * Its own `<form>` is why it rides its station rather than sitting inside the
 * closing block: a form cannot nest in a form, and the closing act below must
 * survive a note being saved.
 */
export function RecapNoteEditor({ context }: { context: RecapNoteEditorContext }) {
  const {
    action,
    shoutout,
    saved,
    t,
    photos = [],
    deletePhotoAction,
    crewPhotos = [],
    crewPhotoInputId = "crew-recap-photo",
    uploadCrewPhotoAction,
    deleteCrewPhotoAction,
    photosOn = true,
    tripId,
    recapSendAction,
    toggleRecapAutoSendPauseAction,
    recapAutoSendAt,
    recapAutoSendAtLabel,
    recapAutoSendPaused = false,
    recapFailed = false,
    recapNowMs,
    recapSentAt,
    recapSentAtLabel,
    recapStatusSummary,
  } = context;
  const recapLocked = Boolean(recapSentAt);
  const crewCanAdd = !recapLocked && photosOn;
  const statusSummary =
    recapStatusSummary ??
    (recapLocked && recapSentAt && recapSentAtLabel
      ? t("closeout.recap.sent", { time: recapSentAtLabel })
      : t("trips.recapNote.description"));
  const recapSummary =
    recapStatusSummary ??
    (recapLocked && recapSentAt && recapSentAtLabel
      ? t("closeout.recap.sent", { time: recapSentAtLabel })
      : t("trips.recapNote.emptySummary"));
  return (
    // No rule of its own: the station that mounts this owns the hairline above it
    // (`ClosingStation`), because on a departure that also carries the unsold-seats row a
    // `border-t` here landed a second hairline twelve pixels under that row's own closing one, with
    // nothing at all between them.
    <details open={saved} className="group/recap">
      <summary
        data-device-text-row=""
        className="flex min-h-11 cursor-pointer list-none flex-wrap content-center items-center gap-x-3 gap-y-0.5 text-sm [&::-webkit-details-marker]:hidden sm:-mb-3 sm:flex-nowrap sm:py-3 sm:group-open/recap:mb-0"
      >
        <span className={`${ledgerKindColumnClass} shrink-0 font-medium`}>
          {t("closeout.recap.summaryHeading")}
        </span>
        <span
          data-device-text-sentence=""
          className="min-w-0 text-muted group-open/recap:hidden max-sm:order-last max-sm:basis-full max-md:line-clamp-2 sm:flex-1 md:truncate"
        >
          {recapSummary}
        </span>
        <DisclosureCaret className="ms-auto text-muted group-open/recap:rotate-90" />
      </summary>
      {recapLocked ? <p className="mt-2 max-w-2xl text-sm text-muted">{statusSummary}</p> : null}

      <form action={action} className="mt-3">
        <Field label={t("trips.recapNote.heading")}>
          <textarea
            name="recapShoutout"
            rows={3}
            maxLength={400}
            defaultValue={shoutout ?? ""}
            disabled={recapLocked}
            placeholder={t("trips.recapNote.placeholder")}
            className={textareaClassFor(3)}
          />
        </Field>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          {!recapLocked ? (
            <SubmitButton
              pendingLabel={t("words.busy.saving")}
              className={buttonClass({ variant: "secondary", size: "sm" })}
            >
              {t("trips.recapNote.save")}
            </SubmitButton>
          ) : null}
          {!recapLocked && context.draftShoutout ? (
            <AssistFillButton
              draft={context.draftShoutout}
              label={t("deskAssists.draft")}
              pendingLabel={t("deskAssists.drafting")}
              emptyLabel={t("deskAssists.nothing")}
            />
          ) : null}
          <FormStatus tone={saved ? "success" : undefined}>
            {saved ? t("trips.notices.recapNote") : null}
          </FormStatus>
        </div>
      </form>

      {!photosOn && (crewPhotos.length > 0 || photos.length > 0) ? (
        <p className="mt-6 text-sm text-muted">{t("trips.recapPhotos.hiddenFromDivers")}</p>
      ) : null}

      {uploadCrewPhotoAction && deleteCrewPhotoAction && (crewPhotos.length > 0 || crewCanAdd) ? (
        <section className="mt-6">
          <GroupLabel as="h4" meta={crewPhotos.length > 0 ? crewPhotos.length : undefined}>
            {t("closeout.crewPhotos.heading")}
          </GroupLabel>
          <p className="mt-1 text-sm text-muted">{t("closeout.crewPhotos.description")}</p>
          <ul className={RECAP_GALLERY_CLASS}>
            {crewPhotos.map((photo) => (
              <li
                key={photo.id}
                className={sectionCardClass({ padding: "none", className: "overflow-hidden" })}
              >
                <div className="relative aspect-square w-full">
                  <Image
                    src={photo.imageUrl}
                    alt={t("closeout.crewPhotos.photoAlt")}
                    fill
                    sizes="200px"
                    className="object-cover"
                  />
                </div>
                {!recapLocked ? (
                  <form action={deleteCrewPhotoAction} className="flex justify-end px-1 py-1">
                    <input type="hidden" name="photoId" value={photo.id} />
                    <InlineConfirm
                      triggerLabel={t("closeout.crewPhotos.remove")}
                      triggerClassName={buttonClass({ variant: "danger-ghost", size: "sm" })}
                      confirmClassName={buttonClass({
                        variant: "danger-ghost",
                        size: "sm",
                        busy: true,
                      })}
                      message={t("closeout.crewPhotos.confirmRemove")}
                      confirmLabel={t("closeout.crewPhotos.removeConfirmButton")}
                      cancelLabel={t("closeout.crewPhotos.removeCancel")}
                      pendingLabel={t("closeout.crewPhotos.removing")}
                    />
                  </form>
                ) : null}
              </li>
            ))}
            {crewCanAdd ? (
              <li>
                <form action={uploadCrewPhotoAction}>
                  <ImageUploadTile
                    id={crewPhotoInputId}
                    name="crewPhoto"
                    copy={{
                      add: t("closeout.crewPhotos.add"),
                      adding: t("closeout.crewPhotos.adding"),
                      wrongTypeSuffix: t("shared.imageInput.wrongTypeSuffix"),
                      tooBigSuffix: t("shared.imageInput.tooBigSuffix", { maxMb: MAX_IMAGE_MB }),
                    }}
                  />
                </form>
              </li>
            ) : null}
          </ul>
        </section>
      ) : null}

      {photos.length > 0 ? (
        <section className="mt-6">
          <GroupLabel as="h4" meta={photos.length}>
            {t("trips.recapPhotos.heading")}
          </GroupLabel>
          <p className="mt-1 text-sm text-muted">{t("trips.recapPhotos.description")}</p>
          <ul className={RECAP_GALLERY_CLASS}>
            {photos.map((photo) => (
              <li
                key={photo.id}
                className={sectionCardClass({ padding: "none", className: "overflow-hidden" })}
              >
                <div className="relative aspect-square w-full">
                  <Image
                    src={photo.imageUrl}
                    alt={
                      photo.caption ??
                      t("trips.recapPhotos.photoFromAlt", { diverName: photo.diverName })
                    }
                    fill
                    sizes="200px"
                    className="object-cover"
                  />
                </div>
                <div className="flex items-center justify-between gap-1 px-2 py-1">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium">{photo.diverName}</p>
                    {photo.caption ? (
                      <p className="truncate text-xs text-muted">{photo.caption}</p>
                    ) : null}
                    {/* It reaches every recap on the boat (H-20261014-share-photo-with-boat), so whoever
                        takes it down knows how far it went. */}
                    {photo.sharedWithBoat ? (
                      <p className="truncate text-xs text-muted">
                        {t("trips.recapPhotos.sharedWithBoat")}
                      </p>
                    ) : null}
                  </div>
                  {!recapLocked && deletePhotoAction ? (
                    <form action={deletePhotoAction}>
                      <input type="hidden" name="photoId" value={photo.id} />
                      <InlineConfirm
                        triggerLabel={t("trips.recapPhotos.remove")}
                        triggerClassName={buttonClass({
                          variant: "danger-ghost",
                          size: "sm",
                          className: "shrink-0",
                        })}
                        confirmClassName={buttonClass({
                          variant: "danger-ghost",
                          size: "sm",
                          busy: true,
                        })}
                        message={
                          photo.sharedWithBoat
                            ? t("trips.recapPhotos.confirmRemoveShared")
                            : t("trips.recapPhotos.confirmRemove")
                        }
                        confirmLabel={t("trips.recapPhotos.removeConfirmButton")}
                        cancelLabel={t("words.dismiss.neverMind")}
                        pendingLabel={t("trips.recapPhotos.removing")}
                      />
                    </form>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!recapLocked &&
      recapSendAction &&
      toggleRecapAutoSendPauseAction &&
      tripId &&
      recapNowMs !== undefined ? (
        <div className="mt-6 border-t border-border pt-2">
          <RecapSendControl
            sendAction={recapSendAction}
            togglePauseAction={toggleRecapAutoSendPauseAction}
            tripId={tripId}
            autoSendAt={recapAutoSendAt ? recapAutoSendAt.toISOString() : null}
            autoSendAtLabel={recapAutoSendAtLabel}
            paused={recapAutoSendPaused}
            failed={recapFailed}
            nowMs={recapNowMs}
            copy={{
              waiting: t.raw("closeout.recap.waiting"),
              due: t("closeout.recap.due"),
              paused: t("closeout.recap.paused"),
              failed: t("closeout.recap.failed"),
              noScheduledReturn: t("closeout.recap.noScheduledReturn"),
              send: t("closeout.recap.send"),
              sending: t("closeout.recap.sending"),
              pause: t("closeout.recap.pause"),
              pausing: t("closeout.recap.pausing"),
              unpause: t("closeout.recap.unpause"),
              unpausing: t("closeout.recap.unpausing"),
              lessThanMinute: t("closeout.recap.lessThanMinute"),
            }}
          />
        </div>
      ) : null}
    </details>
  );
}
