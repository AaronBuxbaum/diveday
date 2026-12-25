"use client";

import { useRef } from "react";
import { useFormFieldInput } from "@/components/use-form-field-input";
import { toEmail } from "@/lib/people/email";

/**
 * **A changed address never inherits the old tick** (H-20261014-stale-roll-call-recipients owner review #1).
 *
 * The consent box is drawn ticked when an address and its consent are on
 * file, and the form posts the address it was drawn for
 * (`shoreAlertConsentFor`). The server refuses a save whose typed address
 * differs from that one, so without this a staffer changing the address has
 * to clear it and save first. With it, editing the address unticks the box and
 * forgets what it was drawn for, so a new tick is a new tick for the new
 * address. The server rule stands either way; this only spares the round trip.
 *
 * Renders nothing: it finds its own form and listens to the address field.
 */
export function ShoreAlertTickReset() {
  const anchor = useRef<HTMLSpanElement>(null);
  const drawnFor = useRef<string | undefined>(undefined);
  useFormFieldInput(anchor, ["shoreAlertEmail"], ([email], form, typed) => {
    const consent = form.elements.namedItem("shoreAlertConsent");
    const consentFor = form.elements.namedItem("shoreAlertConsentFor");
    if (!(consent instanceof HTMLInputElement) || !(consentFor instanceof HTMLInputElement)) return;
    drawnFor.current ??= toEmail(consentFor.value);
    if (!typed || !drawnFor.current) return;
    if (toEmail(email ?? "") === drawnFor.current) return;
    consent.checked = false;
    consentFor.value = "";
  });
  return <span ref={anchor} hidden />;
}
