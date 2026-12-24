import type * as tables from "../checkout-bookings";
import type { TableFactsOf } from "./table-facts";

export const checkoutBookingsFacts = {
  checkoutBookingsOfEitherPurpose: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
