"use client";

import { useEffect, useRef } from "react";
import { ADD_A_BOOKING_ID } from "./add-a-booking-id";

/**
 * **`?add=1` lands in the add band**: every "Add a booking" door that knows the departure opens it
 * on this page, and the staffer's next keystroke belongs in the band's first field, not at the top
 * of the roster.
 */
export function OpenAddBand() {
  const anchor = useRef<HTMLSpanElement>(null);
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    const band = anchor.current?.closest<HTMLElement>(`#${ADD_A_BOOKING_ID}`);
    const field = band?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea");
    if (!band) return;
    band.scrollIntoView({ block: "start" });
    field?.focus({ preventScroll: true });
    const marker = anchor.current;
    marker?.setAttribute("data-open-add-band-settled", "");
    return () => marker?.removeAttribute("data-open-add-band-settled");
  }, []);
  return <span ref={anchor} data-open-add-band="" hidden />;
}
