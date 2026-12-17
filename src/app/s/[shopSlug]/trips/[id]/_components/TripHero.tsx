import { PhotoLightbox } from "@/components/PhotoLightbox";
import { StoredPhoto } from "@/components/StoredPhoto";
import { TONE_PANEL_CLASS } from "@/components/ui/card";
import type { AppDb } from "@/db/client";
import { getBoatById } from "@/features/crew-and-boats/boats";
import type { PublicRun } from "@/features/trips/series-next";
import type { DiverTranslator } from "@/i18n/messages";
import { publicTripCalendarPath } from "@/lib/public-site/public-routes";
import { formatDateTimeTz, formatShortDate } from "@/lib/time/format";
import type { MinimumSeatsState } from "@/lib/trips/minimum-seats";
import { runCadenceWords } from "../../../_components/run-cadence";
import { lightboxWords } from "../../../_components/ShopPhotoStrip";
import { TripActions } from "./TripActions";
import { TripHeader } from "./TripHeader";

type HeaderProps = Parameters<typeof TripHeader>[0];

/**
 * **The departure's hero**: its header, the two conveniences inside it, the day's cover photo, and
 * the only two notes that stand above the reading — the conditions hold and the head count the
 * departure needs.
 */
export function TripHero({
  shop,
  trip,
  meetingDays,
  locale,
  isEmbed,
  shopSlug,
  coverPhoto,
  minimumSeats,
  run = null,
  t,
}: {
  shop: HeaderProps["shop"] & { timezone: string };
  trip: HeaderProps["trip"] & { id: string; conditionsHold: boolean };
  meetingDays: HeaderProps["meetingDays"];
  locale: string;
  isEmbed: boolean;
  shopSlug: string;
  coverPhoto: string | null;
  minimumSeats: MinimumSeatsState;
  /** The run this departure is one of, or null. */
  run?: PublicRun | null;
  t: DiverTranslator;
}) {
  const tripId = trip.id;
  // "Runs every Saturday · next Sat, Oct 24": said only while a next date sells.
  const runLine = run?.next
    ? t("trip.runLine", {
        cadence: runCadenceWords(t, locale, run),
        date: formatShortDate(run.next, locale, shop.timezone),
      })
    : null;
  return (
    <div>
      <TripHeader
        shop={shop}
        trip={trip}
        meetingDays={meetingDays}
        locale={locale}
        embed={isEmbed}
        showMeetingPoint={false}
        runLine={runLine}
      />
      {isEmbed ? null : <TripActions calendarUrl={publicTripCalendarPath(shopSlug, tripId)} />}
      {coverPhoto && !isEmbed ? (
        <StoredPhoto
          src={coverPhoto}
          alt=""
          className="mt-6 aspect-[3/2] w-full rounded-panel"
          sizes="(min-width: 640px) 33rem, 92vw"
          priority
        />
      ) : null}
      {trip.conditionsHold ? (
        <div role="status" className={`mt-5 ${TONE_PANEL_CLASS} border-warning/40 bg-warning/10`}>
          <h2 className="font-semibold">{t("trip.conditionsHoldHeading")}</h2>
          <p className="mt-1 text-sm text-muted">{t("trip.conditionsHoldBody")}</p>
        </div>
      ) : null}
      {/* The promise, stated before anyone pays: what this departure needs to
              run, and the exact moment the answer arrives. It is what makes the
              automatic cancellation fair rather than abrupt — a diver who books
              a boat that needs four people knows that, and knows when they'll
              hear (ADR 20260813-minimum-head-count-departures). Dropped once the
              count is met, because then there is nothing conditional left to
              say, and on a departure that already sailed or was cancelled. */}
      {minimumSeats.kind === "short" || minimumSeats.kind === "due" ? (
        // Sunken fill, no border: a stated fact about the departure, not a
        // warning — it wears the same quiet material as the supporting
        // reading, one step below the amber conditions banner above.
        <p className="mt-5 rounded-inset bg-surface-sunken p-4 text-sm text-muted">
          {t("trip.minimumSeatsNotice", {
            minimum: minimumSeats.minimum,
            deadline: formatDateTimeTz(minimumSeats.decidesAt, locale, shop.timezone),
          })}
        </p>
      ) : null}
    </div>
  );
}

export async function TripBoatPhoto({
  db,
  shopId,
  boatId,
  t,
}: {
  db: AppDb;
  shopId: string;
  boatId: string | null;
  t: DiverTranslator;
}) {
  const boat = boatId ? await getBoatById(db, shopId, boatId) : null;
  if (!boat?.photoUrl) return null;
  return (
    <figure className="flex items-center gap-4">
      <div className="size-24 shrink-0">
        <PhotoLightbox
          photos={[{ src: boat.photoUrl, alt: boat.name }]}
          words={lightboxWords(t)}
          // Twice the 96px box, so a phone at 2x and a desktop at 1x both get a frame with pixels to
          // spare; at `96px` the srcset's smallest candidates were stretched and the boat blurred.
          sizes="192px"
          thumbClassName="size-24 rounded-lg"
        />
      </div>
      <figcaption>
        <p className="font-medium">{t("trip.boatYoullBeOn", { name: boat.name })}</p>
      </figcaption>
    </figure>
  );
}
