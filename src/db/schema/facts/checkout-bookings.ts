import type * as tables from "../checkout-bookings";
import type { TableFactsOf } from "./table-facts";

export const checkoutBookingsFacts = {
  checkoutBookingsOfEitherPurpose: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
    exportWithout: {
      id: "a surrogate id that says nothing beyond the checkout and the booking, both exported",
    },
    erasure: {
      kept: "how one checkout's money split across the seats it paid for — five amounts and two ids",
    },
  },
} satisfies TableFactsOf<typeof tables>;
