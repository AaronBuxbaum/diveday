import type * as tables from "../reviews";
import type { TableFactsOf } from "./table-facts";

export const reviewsFacts = {
  recapPhotos: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: "swept",
  },
  tripRecapPhotos: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: {
      kept: "the shop’s photographs of a departure, uploaded by a staff member and attached to the trip rather than to anyone on it. A photo *of* a diver is `recap_photos`, which the erasure deletes and queues for blob deletion",
    },
    people: {
      uploadedByPersonId: { kind: "actor", merge: "leave", why: "who uploaded the photo" },
    },
  },
  tripReviews: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubReviews",
        export: "own",
      },
      crewThanksPersonId: {
        kind: "crew",
        merge: "leave",
        why: "names a crew member of the departure, a staff record whose own merge is refused; the pointer stays on the id it had",
        erase: "keep",
        eraseWhy:
          "a pointer at an erased person discloses nothing: the name is joined at read; the words are the diver's, kept through the crew member's erasure (Aaron, 2026-11-05, #3913) and cleared by the diver's own",
        export: "withheld",
        exportWhy:
          "words another diver wrote about this crew member; the writer's own export carries them, and a staffer's request does not hand over a diver's words",
      },
      crewThanksRuledByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "names the staffer who ruled on the thanks, a staff record whose own merge is refused; the pointer stays on the id it had",
        erase: "keep",
        export: "withheld",
        exportWhy: "a staff moderation record, not the diver's own words",
      },
    },
  },
  reviewReplies: {
    retention: {
      outside: "lives as long as the review it answers, and goes the way the review goes",
    },
    export: { foldedInto: "trip_reviews.csv `shop_reply`, the one live reply per review" },
    erasure: "swept",
    people: {
      writtenByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer wrote the shop's reply",
      },
    },
  },
  reviewModerationEvents: {
    retention: {
      unbounded:
        "The shop activity log reads it as the record of moderation; a note on the diver's own review is redacted on erasure, a mention is not, and staff identities resolve live. Chosen over the activity window (ADR 20260813-review-moderation-has-a-floor).",
    },
    export: "file",
    erasure: "swept",
    people: {
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who published or withheld the review",
      },
    },
  },
  recapPulses: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: "swept",
    // Private recap feedback moves like the review (ADR 20260904-reef-all-the-way-down, D40); unique per booking.
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubPrivateWord",
        export: "own",
      },
      addressedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer picked the pulse up",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
