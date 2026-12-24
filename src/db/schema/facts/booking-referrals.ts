import type * as tables from "../booking-referrals";
import type { TableFactsOf } from "./table-facts";

export const bookingReferralsFacts = {
  bookingReferrals: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: { foldedInto: "bookings.csv `referred_by_booking_id`" },
  },
} satisfies TableFactsOf<typeof tables>;
