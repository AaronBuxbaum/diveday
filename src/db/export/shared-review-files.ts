import type { reviewModerationEvents } from "@/db/schema";
import { EXPORT_FILE_NOTES } from "@/lib/records/export";
import { type ShopRow, sharedFile } from "./shared-files";

export const RECAP_PHOTOS_CSV = sharedFile<ShopRow<"recapPhotoRows">>({
  file: "recap_photos.csv",
  columns: [
    { header: "id", in: "both", value: (row) => row.id },
    { header: "booking_id", in: "both", value: (row) => row.bookingId },
    { header: "trip_id", in: "shop", value: (row) => row.tripId },
    { header: "image_url", in: "both", value: (row) => row.imageUrl },
    { header: "caption", in: "both", value: (row) => row.caption },
    { header: "shared_with_boat_at", in: "both", value: (row) => row.sharedWithBoatAt },
    { header: "created_at", in: "both", value: (row) => row.createdAt },
  ],
  shop: {
    rows: ({ recapPhotoRows }) => recapPhotoRows,
    note: EXPORT_FILE_NOTES["recap_photos.csv"],
  },
  diver: {
    rows: ({ recapPhotoRows }) => recapPhotoRows,
    note: "Photos this diver attached to their own post-trip recap pages.",
  },
});

export const TRIP_REVIEWS_CSV = sharedFile<ShopRow<"reviewRows">>({
  file: "trip_reviews.csv",
  columns: [
    { header: "id", in: "both", value: ({ review }) => review.id },
    { header: "booking_id", in: "both", value: ({ review }) => review.bookingId },
    { header: "trip_id", in: "shop", value: ({ review }) => review.tripId },
    { header: "person_id", in: "shop", value: ({ review }) => review.personId },
    { header: "diver_name", in: "shop", value: ({ diverName }) => diverName },
    { header: "rating", in: "both", value: ({ review }) => review.rating },
    { header: "comment", in: "both", value: ({ review }) => review.comment },
    { header: "is_standout", in: "shop", value: ({ review }) => review.isStandout },
    { header: "is_published", in: "both", value: ({ review }) => review.publishedAt !== null },
    { header: "published_at", in: "both", value: ({ review }) => review.publishedAt },
    // The optional thanks line to one crew member: the diver's
    // own words, which they take with them; who it is for and staff's ruling on it are the shop's.
    { header: "crew_thanks", in: "both", value: ({ review }) => review.crewThanks },
    {
      header: "crew_thanks_person_id",
      in: "shop",
      value: ({ review }) => review.crewThanksPersonId,
    },
    {
      header: "crew_thanks_ruling",
      in: "shop",
      value: ({ review }) => review.crewThanksRuling,
    },
    {
      header: "crew_thanks_ruled_at",
      in: "shop",
      value: ({ review }) => review.crewThanksRuledAt,
    },
    {
      header: "crew_thanks_ruled_by_person_id",
      in: "shop",
      value: ({ review }) => review.crewThanksRuledByPersonId,
    },
    { header: "created_at", in: "both", value: ({ review }) => review.createdAt },
    { header: "updated_at", in: "shop", value: ({ review }) => review.updatedAt },
    // The shop's live public reply under the review (`review_replies`, folded).
    { header: "shop_reply", in: "shop", value: ({ replyBody }) => replyBody },
  ],
  shop: { rows: ({ reviewRows }) => reviewRows, note: EXPORT_FILE_NOTES["trip_reviews.csv"] },
  diver: {
    rows: ({ reviewRows, person }) =>
      reviewRows.map((review) => ({ review, diverName: person.fullName, replyBody: null })),
    note: "This diver's own trip reviews.",
  },
});

/**
 * The private word a diver sent the shop about their day. The diver's
 * own bundle carries their pulses, words and categories alike; which staffer
 * picked one up, and when, is the shop's own handling and stays in its file.
 */
export const RECAP_PULSES_CSV = sharedFile<ShopRow<"recapPulseRows">>({
  file: "recap_pulses.csv",
  columns: [
    { header: "id", in: "both", value: ({ pulse }) => pulse.id },
    { header: "booking_id", in: "both", value: ({ pulse }) => pulse.bookingId },
    { header: "trip_id", in: "shop", value: ({ pulse }) => pulse.tripId },
    { header: "person_id", in: "shop", value: ({ pulse }) => pulse.personId },
    { header: "diver_name", in: "shop", value: ({ diverName }) => diverName },
    // Codes, not sentences — `recap_pulse_category`. The words are
    // DiveDay's copy in the reader's language, and a CSV has no reader
    // to resolve them for, so the slug is the durable fact. Same call
    // `observed_species_slug` makes.
    { header: "categories", in: "both", value: ({ pulse }) => JSON.stringify(pulse.categories) },
    { header: "note", in: "both", value: ({ pulse }) => pulse.note },
    { header: "addressed_at", in: "shop", value: ({ pulse }) => pulse.addressedAt },
    {
      header: "addressed_by_person_id",
      in: "shop",
      value: ({ pulse }) => pulse.addressedByPersonId,
    },
    { header: "deleted_at", in: "both", value: ({ pulse }) => pulse.deletedAt },
    { header: "created_at", in: "both", value: ({ pulse }) => pulse.createdAt },
    { header: "updated_at", in: "shop", value: ({ pulse }) => pulse.updatedAt },
  ],
  shop: {
    rows: ({ recapPulseRows }) => recapPulseRows,
    note: EXPORT_FILE_NOTES["recap_pulses.csv"],
  },
  diver: {
    rows: ({ recapPulseRows, person }) =>
      recapPulseRows.map((pulse) => ({ pulse, diverName: person.fullName })),
    note: "The private feedback this diver sent the shop after a trip, from their recap link: the categories they picked and any words of their own. A row with deleted_at is one they took back.",
  },
});

export const REVIEW_MODERATION_EVENTS_CSV = sharedFile<{
  event: typeof reviewModerationEvents.$inferSelect;
  staffName: string | undefined;
}>({
  file: "review_moderation_events.csv",
  columns: [
    { header: "id", in: "both", value: ({ event }) => event.id },
    { header: "review_id", in: "both", value: ({ event }) => event.reviewId },
    { header: "action", in: "both", value: ({ event }) => event.action },
    { header: "reason", in: "both", value: ({ event }) => event.reason },
    // Staff-typed free text that can name another diver: the shop's file only.
    { header: "reason_note", in: "shop", value: ({ event }) => event.reasonNote },
    { header: "recorded_by_person_id", in: "shop", value: ({ event }) => event.recordedByPersonId },
    { header: "recorded_by_name", in: "both", value: ({ staffName }) => staffName },
    { header: "occurred_at", in: "both", value: ({ event }) => event.occurredAt },
  ],
  shop: {
    rows: ({ reviewModerationRows }) => reviewModerationRows,
    note: EXPORT_FILE_NOTES["review_moderation_events.csv"],
  },
  diver: {
    rows: ({ reviewModerationRows, personName }) =>
      reviewModerationRows.map((event) => ({
        event,
        staffName: personName.get(event.recordedByPersonId),
      })),
    note: "Every time staff published or hid one of this diver's reviews, and why.",
  },
});
