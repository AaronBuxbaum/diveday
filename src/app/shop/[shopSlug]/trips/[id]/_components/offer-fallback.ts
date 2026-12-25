import type { StaffTranslator } from "@/i18n/staff-messages";

/** The interests an offer may reach, with what the composer fallback needs of each. */
export type OfferSeatInterest = { interestId: string; name: string; email: string | null };

/** The departure a seat is offered on, as the message to a diver names it. */
export type OfferedTrip = {
  bookingPath: string;
  shopName: string;
  tripTitle: string;
  tripWhen: string;
};

/** The offer to one diver as the staffer can send it: a mail draft, or with no address the text. */
export type OfferFallback = {
  interest: OfferSeatInterest;
  mailto: string | null;
  message: string;
};

/** Writes the offer the shop's mail could not send, linking to the origin the staffer is on. */
export function offerFallback(
  t: StaffTranslator,
  interest: OfferSeatInterest,
  { bookingPath, shopName, tripTitle, tripWhen }: OfferedTrip,
): OfferFallback {
  const bookingUrl = new URL(bookingPath, window.location.origin).toString();
  const firstName = interest.name.split(" ")[0] || interest.name;
  const subject = t("trips.whoWantsIn.emailSubject", { tripTitle });
  const body = t("trips.whoWantsIn.emailBody", {
    firstName,
    tripTitle,
    tripWhen,
    shopName,
    bookingUrl,
  });
  return {
    interest,
    message: `${subject}\n\n${body}`,
    mailto: interest.email
      ? `mailto:${encodeURIComponent(interest.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
      : null,
  };
}
