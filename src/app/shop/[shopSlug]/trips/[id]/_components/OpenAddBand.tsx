"use client";

import { useRef } from "react";
import { useFocusWhenShown } from "@/components/use-focus-when-shown";
import { ADD_A_BOOKING_ID } from "./add-a-booking-id";

/**
 * **`?add=1` lands in the add band**: every "Add a booking" door that knows the departure opens it
 * on this page, and the staffer's next keystroke belongs in the band's first field, not at the top
 * of the roster.
 */
export function OpenAddBand() {
  const anchor = useRef<HTMLSpanElement>(null);
  useFocusWhenShown({
    shown: true,
    region: () => anchor.current?.closest<HTMLElement>(`#${ADD_A_BOOKING_ID}`),
    control: "input:not([type=hidden]), select, textarea",
    block: "start",
    onSettled: () => {
      const marker = anchor.current;
      marker?.setAttribute("data-open-add-band-settled", "");
      return () => marker?.removeAttribute("data-open-add-band-settled");
    },
  });
  return <span ref={anchor} data-open-add-band="" hidden />;
}
