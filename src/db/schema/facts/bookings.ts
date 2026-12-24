import type * as tables from "../bookings";
import type { TableFactsOf } from "./table-facts";

export const bookingsFacts = {
  bookings: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
  },
  bookingCapabilities: {
    retention: "window",
    export: { excluded: "a bearer credential, never exported" },
  },
} satisfies TableFactsOf<typeof tables>;
