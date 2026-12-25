import {
  type DepartureCall,
  departureCallText,
  messageFor,
  type Notification,
  recapText,
  reminderTexts,
} from "@/lib/messages/notifications";
import { DAY_MS, HOUR_MS, nowDate } from "@/lib/time/clock";
import {
  type MeetingPointShopRow,
  meetingPointForMessage,
  meetingPointOfRows,
} from "@/lib/trips/meeting-point";

/**
 * The "Messages your divers get" page's question (notifications-15): every
 * message rendered from sample facts in the chosen language. Reads nothing.
 */
export function getDiverMessagesPage(
  shop: GalleryShop,
  locale: "en-US" | "es-ES",
  sample: { diverName: string; tripTitle: string; alternativeTitle: string },
  now: Date = nowDate(),
) {
  return { messages: diverMessageGallery(shop, locale, now, sample) };
}

/** One message a diver can get, as each channel carries it (notifications-15). */
export type GalleryMessage = {
  id: GalleryMessageId;
  email: { subject: string; html: string };
  /** The SMS body before the STOP line; null where the message is email only. */
  text: string | null;
};

export const GALLERY_MESSAGE_IDS = [
  "trip_reminder_7d",
  "trip_reminder_24h",
  "trip_conditions_hold",
  "trip_going",
  "trip_back_on",
  "trip_blowout",
  "trip_minimum_not_met",
  "trip_recap",
] as const;
type GalleryMessageId = (typeof GALLERY_MESSAGE_IDS)[number];

export type GalleryShop = MeetingPointShopRow & {
  id: string;
  timezone: string;
  dockCallMinutes: number;
};

const SAMPLE_ID = "00000000-0000-4000-8000-000000000000";
const SAMPLE_URL = "https://dive.day/s/sample";

type GalleryEntry = { id: GalleryMessageId; notification: Notification; text: string | null };

type ReminderSample = {
  shop: GalleryShop;
  locale: "en-US" | "es-ES";
  diverName: string;
  base: {
    shopId: string;
    to: string;
    locale: "en-US" | "es-ES";
    shopName: string;
    tripTitle: string;
    startsAt: Date;
    timezone: string;
  };
  endsAt: Date;
};

function galleryReminders({
  shop,
  locale,
  diverName,
  base,
  endsAt,
}: ReminderSample): GalleryEntry[] {
  const { tripTitle, startsAt } = base;
  const reminder = { ...base, bookingId: SAMPLE_ID, dockCallMinutes: shop.dockCallMinutes };
  const outstanding = ["waiver_pending", "certification_missing"] as const;
  const reminderText = (lead: "week" | "day") =>
    reminderTexts(locale, {
      shopName: shop.name,
      tripTitle: tripTitle,
      startsAt,
      endsAt,
      timezone: shop.timezone,
      lead,
      dockCallMinutes: shop.dockCallMinutes,
      outstanding: [...outstanding],
      medicalReview: false,
      materials: [],
      diveMode: "boat",
      readinessUrl: SAMPLE_URL,
    }).sms;
  return [
    {
      id: "trip_reminder_7d",
      notification: {
        kind: "trip_reminder_7d",
        ...reminder,
        open: outstanding.length,
        readinessUrl: SAMPLE_URL,
      },
      text: reminderText("week"),
    },
    {
      id: "trip_reminder_24h",
      notification: {
        kind: "trip_reminder_24h",
        ...reminder,
        diverName,
        outstanding: [...outstanding],
        meetingPoint: meetingPointForMessage(
          meetingPointOfRows(shop, {
            meetingPointLabel: null,
            meetingPointAddress: null,
            arrivalLandmark: null,
            arrivalParkingNote: null,
          }),
        ),
        readinessUrl: SAMPLE_URL,
      },
      text: reminderText("day"),
    },
  ];
}

/**
 * **Every message a diver gets, from sample facts, in one language**: the
 * email through the real renderer and the text through the real text
 * renderers, so what a shop sees here is what a diver receives. Nothing is
 * sent and nothing is read; the departure is two days after `now`.
 */
function diverMessageGallery(
  shop: GalleryShop,
  locale: "en-US" | "es-ES",
  now: Date,
  sample: { diverName: string; tripTitle: string; alternativeTitle: string },
): GalleryMessage[] {
  const startsAt = new Date(now.getTime() + 2 * DAY_MS);
  const endsAt = new Date(startsAt.getTime() + 4 * HOUR_MS);
  const base = {
    shopId: shop.id,
    to: "diver@example.com",
    locale,
    shopName: shop.name,
    tripTitle: sample.tripTitle,
    startsAt,
    timezone: shop.timezone,
  };
  const seat = { ...base, diverName: sample.diverName, tripId: SAMPLE_ID };
  const call = (kind: DepartureCall) =>
    departureCallText(kind, {
      locale,
      shopName: shop.name,
      tripTitle: sample.tripTitle,
      startsAt,
      timezone: shop.timezone,
      url: SAMPLE_URL,
    });
  const entries: GalleryEntry[] = [
    ...galleryReminders({ shop, locale, diverName: sample.diverName, base, endsAt }),
    {
      id: "trip_conditions_hold",
      notification: {
        kind: "trip_conditions_hold",
        ...seat,
        seatId: SAMPLE_ID,
        conditionsSummary: null,
        tripUrl: SAMPLE_URL,
        publishedAt: now,
      },
      text: call("conditionsHold"),
    },
    {
      id: "trip_going",
      notification: {
        kind: "trip_going",
        ...seat,
        seatId: SAMPLE_ID,
        tripUrl: SAMPLE_URL,
        clearedAt: now,
      },
      text: call("going"),
    },
    {
      id: "trip_back_on",
      notification: {
        kind: "trip_back_on",
        ...seat,
        seatId: SAMPLE_ID,
        tripUrl: SAMPLE_URL,
        backOnAt: now,
      },
      text: call("backOn"),
    },
    {
      id: "trip_blowout",
      notification: {
        kind: "trip_blowout",
        ...base,
        diverName: sample.diverName,
        blowoutDiverId: SAMPLE_ID,
        bookingId: SAMPLE_ID,
        paymentStory: "refunded",
        alternatives: [
          {
            title: sample.alternativeTitle,
            startsAt: new Date(startsAt.getTime() + DAY_MS),
            bookingUrl: SAMPLE_URL,
          },
        ],
        scheduleUrl: SAMPLE_URL,
      },
      text: call("blowout"),
    },
    {
      id: "trip_minimum_not_met",
      notification: {
        kind: "trip_minimum_not_met",
        ...seat,
        bookingId: SAMPLE_ID,
        minimumBookings: 4,
        bookedCount: 2,
        paymentStory: "refunded",
        scheduleUrl: SAMPLE_URL,
      },
      text: call("minimumNotMet"),
    },
    {
      id: "trip_recap",
      notification: {
        kind: "trip_recap",
        ...base,
        bookingId: SAMPLE_ID,
        recapUrl: SAMPLE_URL,
        unsubscribeUrl: SAMPLE_URL,
        diverName: sample.diverName,
      },
      text: recapText(locale, { shopName: shop.name, recapUrl: SAMPLE_URL }),
    },
  ];
  return entries.map(({ id, notification, text }) => {
    const email = messageFor(notification);
    return { id, email: { subject: email.subject, html: email.html }, text };
  });
}
