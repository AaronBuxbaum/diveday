import { submitInquiryAction } from "@/app/actions/inquiry";
import { DateRequestForm } from "@/components/DateRequestForm";
import { DisclosureRowList } from "@/components/ui/disclosure";
import { dateRequestCopy } from "@/i18n/date-request-copy";
import type { DiverTranslator } from "@/i18n/messages";
import { FindMyBookingForm } from "./FindMyBookingForm";
import { LastMinuteListForm } from "./LastMinuteListForm";

/**
 * **The three asks under the board**, as one group of hairline rows (the course FAQ's and the trip
 * briefing's face, B35): ask for a date that is not on the board, be told when a seat goes cheap,
 * recover the link to a booking already made.
 */
export function MoreWaysRows({
  shopSlug,
  quiet,
  promotedAsk,
  switches: {
    dateRequestsEnabled,
    lastMinuteListEnabled,
    waitlistEnabled,
    privateChartersEnabled,
    hasBoatDiving,
  },
  everHadDeparture,
  t,
}: {
  shopSlug: string;
  /** The off-season card is up, so its own open composer already carries the date request. */
  quiet: boolean;
  /** `PromotedDateAsk` carries the date request above, at the board's end. */
  promotedAsk: boolean;
  /** The shop's Features switches these rows follow (the shop row itself). */
  switches: {
    dateRequestsEnabled: boolean;
    lastMinuteListEnabled: boolean;
    waitlistEnabled: boolean;
    /** Private charters, offered only at a shop that runs boats. */
    privateChartersEnabled: boolean;
    hasBoatDiving: boolean;
  };
  /** The shop has run a departure at some point (`everHadDepartureRead`). */
  everHadDeparture: boolean;
  t: DiverTranslator;
}) {
  return (
    <DisclosureRowList hairline className="mt-4">
      {/* And not for a shop that switched date requests off (ADR
            20261005-optional-shop-features). */}
      {quiet || promotedAsk || !dateRequestsEnabled ? null : (
        <DateRequestForm
          submitRequest={submitInquiryAction.bind(null, shopSlug, null)}
          askInterest
          sectionId="request-a-date"
          contactEmail={null}
          contactPhone={null}
          collapsible
          offerCharter={privateChartersEnabled && hasBoatDiving}
          copy={dateRequestCopy(t, "dive")}
        />
      )}
      {everHadDeparture && lastMinuteListEnabled ? (
        <LastMinuteListForm shopSlug={shopSlug} waitlistOn={waitlistEnabled} />
      ) : null}
      {everHadDeparture ? <FindMyBookingForm shopSlug={shopSlug} /> : null}
    </DisclosureRowList>
  );
}
