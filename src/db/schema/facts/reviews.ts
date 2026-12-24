import type * as tables from "../reviews";
import type { TableFactsOf } from "./table-facts";

export const reviewsFacts = {
  recapPhotos: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  tripRecapPhotos: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  tripReviews: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  reviewReplies: {
    retention: {
      outside: "lives as long as the review it answers, and goes the way the review goes",
    },
    export: { foldedInto: "trip_reviews.csv `shop_reply`, the one live reply per review" },
  },
  reviewModerationEvents: { retention: "unbounded", export: "file" },
  recapPulses: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
