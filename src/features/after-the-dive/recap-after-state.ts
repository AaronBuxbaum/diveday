import type { ReactNode } from "react";
import type { AppDb } from "@/db/client";
import { listDivePackages } from "@/db/money/dive-packages";
import { type TipPresets, tipPresetsMajor } from "@/db/money/tips";
import { pagedUpcomingTripsWithCounts } from "@/db/trips/trips";
import { recapComputerDives } from "@/features/after-the-dive/computer-dives";
import type { DiveRecordComparison } from "@/features/after-the-dive/dive-record";
import {
  getRecapPulseForBooking,
  MAX_RECAP_PHOTOS_PER_BOOKING,
  type RecapPageData,
  type RecapPhotoView,
  type RecapSite,
} from "@/features/after-the-dive/recap";
import { getReviewForBooking } from "@/features/after-the-dive/reviews";
import { handoffHref, issueBookingHandoff } from "@/features/bookings/booking-handoff";
import { BUDDY_PARAM } from "@/features/bookings/buddy-links";
import { buddyReferralId } from "@/features/bookings/buddy-tokens";
import {
  type BookedDeparture,
  bookedDepartures,
  nextDiveForBooking,
} from "@/features/people/next-dive";
import { nextCourseForDiver } from "@/features/training/course-ladder";
import type { DiverTranslator } from "@/i18n/messages";
import { NEXT_DIVE_REASON_KEYS } from "@/i18n/next-dive-labels";
import { depthText, temperatureText } from "@/i18n/unit-labels";
import { type ProfileSample, profileStats, thinProfile } from "@/lib/after-the-dive/dive-profile";
import type { PostcardImage } from "@/lib/after-the-dive/postcard-image";
import type { RecapPulseCategory } from "@/lib/after-the-dive/recap-pulse-category";
import { type SiteMarkCode, siteMarkFor } from "@/lib/after-the-dive/site-mark";
import { packageOnSale } from "@/lib/money/dive-packages";
import type { ShopCurrency } from "@/lib/money/money";
import type { NextDivePick } from "@/lib/people/next-dive";
import { visitMilestone } from "@/lib/people/visit-milestones";
import {
  publicCoursePath,
  publicPackagesPath,
  publicSchedulePath,
  publicTripPath,
} from "@/lib/public-site/public-routes";
import type { FlySafeAnchor, FlySafeReason } from "@/lib/safety/fly-safe";
import type { BrandDisplayFontCode } from "@/lib/shop-setup/brand";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { type TemperatureUnit, temperatureUnitFor } from "@/lib/sites/temperature-units";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  formatDateTimeTz,
  formatDateWithYear,
  formatOrdinal,
  formatRelativeDay,
  formatShortDate,
  formatTime,
  formatTimeTz,
  formatWeekdayTime,
} from "@/lib/time/format";

/** Everything `AfterState` renders; it lives beside its one assembler so this module never reaches into a route. */
export type AfterStateProps = {
  conservation?: RecapPageData["conservation"];
  t: DiverTranslator;
  locale: string;
  shop: {
    name: string;
    slug: string;
    depthUnit: DepthUnit;
    temperatureUnit: TemperatureUnit;
    /** Where "take it to Google" goes, or null when the shop has set none. */
    reviewUrl: string | null;
    /** Null renders DiveDay's own. */
    brandColor: string | null;
    brandDisplayFont: BrandDisplayFontCode | null;
  };
  /** The day's site, drawn in the illustration hand on the record's face. */
  siteMark: SiteMarkCode;
  /** No `plannedDives`: it is what the shop typed, not a count of dives this diver made. */
  trip: Pick<
    RecapPageData["trip"],
    "title" | "waterTemperatureC" | "visibilityMeters" | "surfaceConditions" | "boatName" | "crew"
  >;
  when: string;
  /**
   * `asOf` lets a signer spot a page printed from an old tab. `signable` needs a roll-call `boarded`
   * or the desk's sighting: a clock alone says nothing about a diver who never came.
   */
  sheet: { reference: string; asOf: string; signable: boolean };
  diverName: string;
  sites: RecapSite[];
  /** Null when the day went to plan. */
  diveRecord: DiveRecordComparison | null;
  /** `anchor` picks the sentence: the last recorded exit, or the day's scheduled end. Gates nothing. */
  flySafe: { when: string; hours: number; anchor: FlySafeAnchor; reason: FlySafeReason } | null;
  /** What the place may hold, never what this dive did: kept apart from `observedSpecies`. */
  fieldGuide: { siteName: string; rows: { id: string; catalogSlug: string | null }[] }[];
  /** Catalog slugs the crew recorded, in dive order; never inferred from the guide. */
  observedSpecies: string[];
  /** From the diver's own computer file; no chart is drawn without a recording behind it. */
  computerDives: RecapProfileDive[];
  course: RecapPageData["course"];
  shoutout: string | null;
  photos: RecapPhotoView[];
  maxPhotos: number;
  /** Whether the shop takes recap photos (Features); off, no photo door is drawn. */
  photosOn: boolean;
  /** Dive days with this shop, native bookings and imported visits merged. */
  visitCount: number;
  currency: ShopCurrency;
  /** A *new* tip may be started right now (the shop's Stripe account can take one). */
  canTip: boolean;
  tip: RecapPageData["tip"];
  /** Tip presets in major units, scaled by the same table as the tip bounds. */
  tipPresets: TipPresets;
  canReview: boolean;
  ownReview: {
    rating: number;
    comment: string | null;
    crewThanks: string | null;
    crewThanksChoice: string | null;
  } | null;
  /** The crew a diver can thank under the review; none, no thanks field. */
  crewChoices: Array<{ choice: string; name: string }>;
  /** Never a review and never public. */
  ownPulse: { categories: RecapPulseCategory[]; note: string | null } | null;
  /** Attacker-supplied: every read goes through `noticeFromParam`. */
  params: { review?: string; photo?: string; tip?: string; pulse?: string };
  nextDeparture: { title: string; when: string } | null;
  /** Carries no URL, token or slug: the reason this surface exports an image rather than a share link. */
  postcard: PostcardImage;
  /** Every candidate went through `decideTripAdmission`. */
  nextDive: NextDivePick | null;
  nextDiveWorded: { when: string; reason: string; levelCovers: string | null } | null;
  /** The pick's booking page carrying this diver's own handoff, or null. */
  nextDiveHref?: string | null;
  /** Null on `/recap`, which is forwardable: a stranger is never told where the diver will be. */
  bookedNext?: { date: string; title: string; time: string } | null;
  whatsNext?: WhatsNextRow | null;
  /**
   * The diver's other days with the shop, as rows that each send a fresh link
   * (H-20261014-other-days-send-fresh). Rendered only on `/ready`; `/recap` passes nothing.
   */
  yourDays?: ReactNode;
  /** Absolute, since it is sent somewhere else; null before a dive. */
  buddyLinkUrl?: string | null;
  /** Recap page only: the files are signed by the recap token, which `/ready` cannot mint. */
  logFilePath?: string | null;
  /** Only from `/ready/<token>`: the recap link is forwardable for 180 days. */
  canShareWithBoat: boolean;
  /** The recap actions, already bound to a signed recap token (the upload, on `/ready`, to its own). */
  actions: {
    submitReview: (formData: FormData) => void | Promise<void>;
    uploadPhoto: (formData: FormData) => void | Promise<void>;
    /** "Stop sharing" on the diver's own photo shared with the boat. */
    unsharePhoto: (formData: FormData) => void | Promise<void>;
    startTip: (formData: FormData) => void | Promise<void>;
    submitPulse: (formData: FormData) => void | Promise<void>;
  };
};

async function nextDiveHandoffHref(
  db: AppDb,
  shop: { id: string; slug: string },
  bookingId: string,
  tripId: string,
): Promise<string | null> {
  const issued = await issueBookingHandoff(db, { shopId: shop.id, bookingId });
  return issued ? handoffHref(publicTripPath(shop.slug, tripId), issued.token) : null;
}

/** Null with no canonical origin: a path nobody can follow out of a message is no link. */
export function recapBuddyLinkUrl(
  shop: { slug: string; buddyLinksEnabled: boolean },
  bookingId: string,
  origin: string | null,
): string | null {
  if (!shop.buddyLinksEnabled || !origin) return null;
  const schedule = new URL(publicSchedulePath(shop.slug), `${origin}/`).toString();
  return `${schedule}?${BUDDY_PARAM}=${buddyReferralId(bookingId)}`;
}

export type WhatsNextRow = { title: string; detail: string; href: string };

/** A diver on at least this many days with the shop is offered a package. */
const PACKAGE_VISIT_COUNT = 2;

/**
 * The course comes first: a diver with a rung left to climb is told about it.
 * The package is for a repeat diver only, and is the shop's first one on sale.
 */
async function whatsNextFor(
  db: AppDb,
  input: { data: RecapPageData; t: DiverTranslator; locale: string; now: Date },
): Promise<WhatsNextRow | null> {
  const { data, t, locale, now } = input;
  const { shop } = data;
  const course = shop.coursesEnabled
    ? await nextCourseForDiver(db, {
        shopId: shop.id,
        personId: data.personId,
        now,
        timeZone: shop.timezone,
      })
    : null;
  if (course) {
    return {
      title: course.title,
      detail: course.nextSessionStartsAt
        ? t("recap.whatsNext.courseFrom", {
            date: formatShortDate(course.nextSessionStartsAt, locale, shop.timezone),
          })
        : t("recap.whatsNext.course"),
      href: publicCoursePath(shop.slug, course.slug),
    };
  }
  if (!shop.divePackagesEnabled || data.visitCount < PACKAGE_VISIT_COUNT) return null;
  const pkg = (await listDivePackages(db, shop.id)).find((row) =>
    packageOnSale(row, shop.timezone, now),
  );
  if (!pkg) return null;
  return {
    title: pkg.name,
    detail: t("recap.whatsNext.package", { count: pkg.diveCount }),
    href: publicPackagesPath(shop.slug),
  };
}

function bookingReference(bookingId: string): string {
  return bookingId.replace(/-/g, "").slice(0, 8).toUpperCase();
}

/** One recorded dive as the recap draws it; samples are thinned for the page. */
type RecapProfileDive = {
  /** Source date/time, with an explicit known or unknown timezone. Never a trip association. */
  recordedAt: string;
  device: string | null;
  maxMeters: number | null;
  averageMeters: number | null;
  durationSeconds: number | null;
  /** The coldest sample's water temperature, when the computer logged one. */
  coldestC: number | null;
  samples: ProfileSample[];
};

function recapProfileDive(
  row: Awaited<ReturnType<typeof recapComputerDives>>["dives"][number],
  { t, locale, shop }: { t: DiverTranslator; locale: string; shop: { timezone: string } },
): RecapProfileDive {
  const samples = row.samples.map(({ seconds, depthMeters }) => ({
    seconds,
    meters: depthMeters,
  }));
  const stats = profileStats(samples);
  const temperatures = row.samples.flatMap((sample) =>
    sample.temperatureC === undefined ? [] : [sample.temperatureC],
  );
  const dive: RecapProfileDive = {
    recordedAt: row.startInstant
      ? t("recap.profile.recordedAt", {
          date: formatDateWithYear(new Date(row.startInstant), locale, shop.timezone),
          time: formatTimeTz(new Date(row.startInstant), locale, shop.timezone),
        })
      : row.localStart
        ? t("recap.profile.unknownZone", {
            date: formatCalendarDate(row.localStart.slice(0, 10), locale),
            // UTC is a formatting reference for a zone-less wall clock, not an inferred instant.
            time: formatTime(new Date(`${row.localStart}Z`), locale, "UTC"),
          })
        : t("recap.profile.dateOnly", { date: formatCalendarDate(row.localDate, locale) }),
    device: row.device,
    maxMeters: row.maxDepthMeters ?? stats?.maxMeters ?? null,
    averageMeters: stats?.averageMeters ?? null,
    durationSeconds: row.durationSeconds ?? stats?.durationSeconds ?? null,
    coldestC: temperatures.length > 0 ? Math.min(...temperatures) : null,
    samples: thinProfile(samples),
  };
  return dive;
}

function afterStateShop(shop: RecapPageData["shop"]): AfterStateProps["shop"] {
  return {
    name: shop.name,
    slug: shop.slug,
    depthUnit: shop.depthUnit,
    // Stored metric, read in the units the shop actually works in — a shop
    // publishing feet may still read Celsius (src/lib/sites/temperature-units.ts).
    temperatureUnit: temperatureUnitFor(shop),
    reviewUrl: shop.reviewUrl,
    brandColor: shop.brandColor,
    brandDisplayFont: shop.brandDisplayFont,
  };
}

// Field by field: the `Pick` in the type does not strip server-side-only fields.
function afterStateTrip(trip: RecapPageData["trip"]): AfterStateProps["trip"] {
  return {
    title: trip.title,
    waterTemperatureC: trip.waterTemperatureC,
    visibilityMeters: trip.visibilityMeters,
    surfaceConditions: trip.surfaceConditions,
    boatName: trip.boatName,
    crew: trip.crew,
  };
}

export async function buildAfterStateProps(input: {
  db: AppDb;
  data: RecapPageData;
  bookingId: string;
  /** The negotiated request locale — never the shop's own default. */
  locale: string;
  t: DiverTranslator;
  /** `?review=`, `?photo=`, `?tip=`, `?pulse=`, straight off the URL and never trusted. */
  params: { review?: string; photo?: string; tip?: string; pulse?: string };
  actions: AfterStateProps["actions"];
  /** Never from `/recap/<token>`: unrevocable and forwardable, a handoff off it would leak contact details. */
  mintHandoff: boolean;
  /** Only a delivered `/ready` link speaks of the person's other bookings: a redirect proved only a typed name. */
  delivered: boolean;
}): Promise<AfterStateProps> {
  const { db, data, bookingId, locale, t, params, actions } = input;
  const personWide = input.mintHandoff && input.delivered;
  const { shop, trip } = data;
  // A diver who already holds a later seat is offered nothing new.
  const bookedRead = personWide
    ? bookedDepartures(db, {
        shopId: shop.id,
        personId: data.personId,
        now: nowDate(),
        excludeTripId: trip.id,
      })
    : Promise.resolve<BookedDeparture[]>([]);
  const [ownReview, nextDeparture, ownPulse, nextDive, booked, whatsNext, computerRows] =
    await Promise.all([
      getReviewForBooking(db, bookingId),
      nextPublicDeparture(db, shop.id, locale, shop.timezone),
      getRecapPulseForBooking(db, bookingId),
      // The server-side-only fields are read here alone; the props name every field, never spreading `data`.
      nextDiveForBooking(db, {
        shopId: shop.id,
        personId: data.personId,
        justDivedTripId: trip.id,
        dayCourseId: trip.courseId,
        dayShoutout: data.shoutout,
        daySiteNames: data.sites.map((site) => site.name),
        dayLensId: trip.lensId,
        booked: bookedRead,
        noneIfBooked: true,
      }),
      bookedRead,
      whatsNextFor(db, { data, t, locale, now: nowDate() }),
      recapComputerDives(db, {
        shopId: shop.id,
        personId: data.personId,
        date: calendarDateInTimezone(trip.startsAt, shop.timezone),
        timeZone: shop.timezone,
      }),
    ]);
  const computerDives = computerRows.dives.map((row) => recapProfileDive(row, { t, locale, shop }));
  const [firstBooked] = booked;
  const when = formatShortDate(trip.startsAt, locale, shop.timezone);
  const asOf = nowDate();

  return {
    t,
    locale,
    shop: afterStateShop(shop),
    trip: afterStateTrip(trip),
    course: data.course,
    siteMark: siteMarkFor({
      siteName: data.sites[0]?.name ?? null,
      isCourse: data.course !== null,
    }),
    when,
    sheet: {
      reference: bookingReference(bookingId),
      asOf: formatDateTimeTz(asOf, locale, shop.timezone),
      signable: data.seenThatDay.boardedAtRollCall || data.seenThatDay.arrivedAtDesk,
    },
    diverName: data.diverName,
    sites: data.sites,
    diveRecord: data.diveRecord,
    // In the shop's zone: the diver reads it against a flight from where they dived.
    flySafe: data.flySafe
      ? {
          when: formatWeekdayTime(data.flySafe.from, locale, shop.timezone),
          hours: data.flySafe.hours,
          anchor: data.flySafe.anchor,
          reason: data.flySafe.reason,
        }
      : null,
    fieldGuide: data.fieldGuide,
    observedSpecies: data.observedSpecies,
    computerDives,
    conservation: data.conservation,
    shoutout: data.shoutout,
    photos: data.photos,
    maxPhotos: MAX_RECAP_PHOTOS_PER_BOOKING,
    photosOn: data.shop.diverPhotosEnabled,
    visitCount: data.visitCount,
    // Presets share the tip bounds' table, so none sits below the action's minimum.
    currency: data.currency,
    canTip: data.canTip,
    tip: data.tip,
    tipPresets: tipPresetsMajor(data.currency),
    canReview: shop.reviewsEnabled,
    ownReview: ownReview
      ? {
          rating: ownReview.rating,
          comment: ownReview.comment,
          crewThanks: ownReview.crewThanks,
          crewThanksChoice: ownReview.crewThanksChoice,
        }
      : null,
    crewChoices: data.crewChoices,
    ownPulse,
    params,
    nextDeparture,
    postcard: postcardFor({ data, t, locale, when }),
    nextDive,
    nextDiveWorded: nextDive ? wordNextDive(nextDive, t, locale, shop.timezone) : null,
    // A ten-minute handoff, so the next page arrives with this diver's facts folded.
    nextDiveHref:
      nextDive && personWide
        ? await nextDiveHandoffHref(db, shop, bookingId, nextDive.tripId)
        : null,
    whatsNext,
    bookedNext:
      firstBooked && personWide
        ? {
            date: formatShortDate(firstBooked.startsAt, locale, shop.timezone),
            title: firstBooked.title,
            time: formatTime(firstBooked.startsAt, locale, shop.timezone),
          }
        : null,
    canShareWithBoat: input.mintHandoff,
    actions,
  };
}

/** Built here, not in the client, so the picture cannot disagree with the screen. */
function postcardFor(input: {
  data: RecapPageData;
  t: DiverTranslator;
  locale: string;
  when: string;
}): PostcardImage {
  const { data, t, locale, when } = input;
  const { shop, trip } = data;
  const milestone = visitMilestone(data.visitCount);
  const conditions = conditionsLine(data, t);
  const siteNames = data.diveRecord
    ? data.diveRecord.actualSiteNames
    : data.sites.map((site) => site.name);
  const facts: PostcardImage["facts"] = [
    { label: t("recap.diverLabel"), value: data.diverName },
    ...(data.course?.certification
      ? [
          {
            label: t("recap.certifiedLabel"),
            value: t(`course.certificationLevels.${data.course.certification.level}`),
          },
        ]
      : []),
    { label: t("recap.dateLabel"), value: when },
    ...(trip.boatName ? [{ label: t("recap.vesselLabel"), value: trip.boatName }] : []),
    ...(trip.crew.length > 0 ? [{ label: t("recap.crewLabel"), value: trip.crew.join(", ") }] : []),
    ...(siteNames.length > 0
      ? [{ label: t("recap.sitesLabel"), value: siteNames.join(", ") }]
      : []),
    ...(conditions ? [{ label: t("recap.conditionsOnTheDay"), value: conditions }] : []),
  ];
  return {
    shopName: shop.name,
    heading: t("recap.logbookHeading"),
    diveDayLine: milestone
      ? milestone === 1
        ? t("recap.milestoneStampFirst")
        : t("recap.milestoneStamp", { ordinal: formatOrdinal(milestone, locale) })
      : t("recap.diveDayNumber", { count: data.visitCount }),
    facts,
    // Filled in by `SavePostcard`, in the diver's browser and nowhere else.
    privateLine: null,
    recordedBy: t("recap.recordedBy", { shopName: shop.name }),
  };
}

/** The day's conditions as one line, or null when nothing was recorded. */
function conditionsLine(data: RecapPageData, t: DiverTranslator): string | null {
  const { shop, trip } = data;
  const parts = [
    trip.waterTemperatureC !== null
      ? `${t("recap.waterTemp")}: ${temperatureText(t, trip.waterTemperatureC, temperatureUnitFor(shop))}`
      : null,
    trip.visibilityMeters !== null
      ? `${t("trip.visibility")}: ${depthText(t, trip.visibilityMeters, shop.depthUnit)}`
      : null,
    trip.surfaceConditions ? `${t("trip.surface")}: ${trip.surfaceConditions}` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function wordNextDive(
  pick: NextDivePick,
  t: DiverTranslator,
  locale: string,
  timeZone: string,
): { when: string; reason: string; levelCovers: string | null } {
  return {
    when: formatRelativeDay(pick.startsAt, nowDate(), locale, timeZone),
    reason: t(NEXT_DIVE_REASON_KEYS[pick.reason], {
      site: pick.reasonSite ?? "",
      course: pick.reasonCourse ?? "",
      lens: pick.reasonLens ?? "",
    }),
    levelCovers: pick.levelCovered
      ? t("recap.nextDiveLevelCovers", {
          level: t(`course.certificationLevels.${pick.levelCovered}`),
        })
      : null,
  };
}

/** A way back to the schedule, not a second storefront: one `publicOnly` row. */
async function nextPublicDeparture(
  db: AppDb,
  shopId: string,
  locale: string,
  timeZone: string,
): Promise<{ title: string; when: string } | null> {
  const { trips } = await pagedUpcomingTripsWithCounts(db, shopId, { limit: 1, publicOnly: true });
  const next = trips[0];
  if (!next) return null;
  return {
    title: next.title,
    when: formatRelativeDay(next.startsAt, nowDate(), locale, timeZone),
  };
}
