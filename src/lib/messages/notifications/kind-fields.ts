import { z } from "zod";
import { DIVER_LOCALES, type DiverLocale, isDiverLocale, toDiverLocale } from "@/i18n/settings";
import { DESK_PAYMENTS } from "@/lib/money/desk-payment";
import { DIVER_EMAIL_MAX } from "@/lib/people/person-fields";
import { isValidCalendarDate } from "@/lib/time/calendar-date";
import {
  isLearningMaterialLink,
  LEARNING_MATERIAL_LIMITS,
  MAX_LEARNING_MATERIALS,
} from "@/lib/training/courses";
import { MEETING_POINT_LIMITS } from "@/lib/trips/meeting-point";

// 320, matching `DIVER_EMAIL_MAX` and therefore every diver-facing form: 64
// local + @ + 255 domain, the RFC 5321 practical limit. The old 200 was an
// arbitrary tighter cap, and it made a real address the app had already
// accepted and stored unsendable — not only on a staff reply but on that
// diver's booking confirmations and waiver links too.
export const emailAddressSchema = z.email().max(DIVER_EMAIL_MAX);

/**
 * A date with no instant in it — "2026-08-06". Refused unless it is a date that
 * actually exists, so a renderer downstream never has to decide what to print
 * for "2026-02-31". Formatted through UTC at the point of display
 * (`formatCalendarDate`), never through a shop's zone, which would shift the day.
 */
export const calendarDateSchema = z.string().refine(isValidCalendarDate);

/**
 * The language this message is written in: the recipient's own recorded locale
 * when DiveDay has one, otherwise the shop's `default_locale` (docs ADR
 * 20260731-per-person-notification-locale, superseding
 * 20260731-notification-locale). Every `Notification` kind carries one except
 * an `operator_alert`, which lands in the founder's own inbox rather than a
 * shop's or diver's. Callers pick the value with {@link recipientLocale}.
 */
export const localeSchema = z.enum(DIVER_LOCALES);

/**
 * Which language to write to this recipient in.
 *
 * `people.locale` is a first-hand signal — captured from a request the diver
 * themselves made (src/db/people/people.ts, `recordDiverOwnLocale`) — so it outranks
 * the shop's declared default, which is a guess about everyone at once. Null,
 * or a stored value DiveDay no longer carries a bundle for, falls straight back
 * to the shop's locale, which is exactly the behaviour every notification had
 * before per-person capture existed.
 *
 * Pass the **recipient's** locale, not "a person in the story". A night-before
 * brief addressed to the crew, a staff invite, or an interest notification landing
 * in the shop's own inbox are all about a diver but not *to* one — those stay
 * on the shop's locale, so they pass `null` here or don't call this at all.
 */
export function recipientLocale(
  personLocale: string | null | undefined,
  shopDefaultLocale: string | null | undefined,
): DiverLocale {
  return isDiverLocale(personLocale) ? personLocale : toDiverLocale(shopDefaultLocale);
}

/**
 * A course's learning materials as a message carries them (ADR
 * 20261008-course-learning-materials). The link is re-checked at the boundary
 * — `https:` only — because the renderer turns it into an `href`.
 */
export const learningMaterialsSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(LEARNING_MATERIAL_LIMITS.name),
      url: z.string().max(LEARNING_MATERIAL_LIMITS.url).refine(isLearningMaterialLink).optional(),
      note: z.string().trim().min(1).max(LEARNING_MATERIAL_LIMITS.note).optional(),
    }),
  )
  .max(MAX_LEARNING_MATERIALS)
  .optional();

/**
 * Where to go for the departure (ux review 2026-10-11, items 4 and 27), as
 * `meetingPointOf` reads it and `meetingPointForMessage` clips it. The map
 * link is built by the renderer from `mapQuery` (`openMapsUrl`), so no
 * caller can put an arbitrary `href` in a diver's inbox through this field.
 */
export const meetingPointSchema = z.object({
  label: z.string().trim().min(1).max(MEETING_POINT_LIMITS.label),
  address: z.string().trim().min(1).max(MEETING_POINT_LIMITS.address).nullish(),
  landmark: z.string().trim().min(1).max(MEETING_POINT_LIMITS.landmark).nullish(),
  parking: z.string().trim().min(1).max(MEETING_POINT_LIMITS.parking).nullish(),
  mapQuery: z.string().trim().min(1).max(MEETING_POINT_LIMITS.mapQuery).nullish(),
});

export const centsSchema = z.number().int().min(1).max(100_000_000);

/**
 * This seat's money as the booking form showed it (`seatMoneyTerms`), or the
 * party's when the lead holds several seats (`partyMoneyTerms`, fourth UX
 * review item 5): a code and amounts in minor units, never a sentence.
 * `seats` is how many priced seats the figure covers; absent means one.
 */
const seatsSchema = z.number().int().min(1).max(100).optional();
export const seatMoneySchema = z.discriminatedUnion("due", [
  z.object({
    due: z.literal("at_shop"),
    amountCents: centsSchema,
    currency: z.string().length(3),
    seats: seatsSchema,
    /** How the shop takes money at the desk (fifth-loop ideas, item 21); absent says nothing. */
    deskPayment: z.enum(DESK_PAYMENTS).optional(),
  }),
  z.object({
    due: z.literal("online"),
    amountCents: centsSchema,
    currency: z.string().length(3),
    seats: seatsSchema,
  }),
  z.object({
    due: z.literal("deposit"),
    depositCents: centsSchema,
    balanceCents: centsSchema,
    currency: z.string().length(3),
    seats: seatsSchema,
  }),
]);

/**
 * The longest trip title a notification carries. `trips.title` is unbounded, so
 * a long stored title is clipped to this with {@link notificationTripTitle}
 * before it is measured: a long title must shorten the subject, never fail the
 * send (security review 20261014, issue #2603).
 */
export const NOTIFICATION_TRIP_TITLE_MAX = 200;

/**
 * A trip title that fits {@link NOTIFICATION_TRIP_TITLE_MAX} as zod measures
 * it (UTF-16 units), ending in "…" when cut, and never splitting a surrogate
 * pair (an emoji in a title stays whole or goes). A title that already fits
 * comes back unchanged apart from the trim.
 */
export function notificationTripTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length <= NOTIFICATION_TRIP_TITLE_MAX) return trimmed;
  let cut = trimmed.slice(0, NOTIFICATION_TRIP_TITLE_MAX - 1);
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

/**
 * **The one `tripTitle` every kind shares.** It shortens rather than rejects,
 * so no writer has to remember to clip a stored title first, and a trip with a
 * long name (a multi-site charter) still sends its mail, its reminder and its
 * roll-call alert. `notificationSchema.parse` is the one door a notification
 * passes before it is sent or queued, so the shortened value is what is sent.
 */
export const tripTitleSchema = z.string().trim().min(1).transform(notificationTripTitle);
