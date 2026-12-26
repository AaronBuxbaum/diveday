import type * as tables from "../booking-referrals";
import type { TableFactsOf } from "./table-facts";

export const bookingReferralsFacts = {
  bookingReferrals: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: { foldedInto: "bookings.csv `referred_by_booking_id`" },
    erasure: {
      kept: "that one seat arrived from another seat's recap link — two booking ids and a timestamp, and nothing else. Both bookings carry their own erasure, so the diver either side of the link is erased where they are stored",
    },
  },
} satisfies TableFactsOf<typeof tables>;
