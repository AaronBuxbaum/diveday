import { type WaiverSendCopy, waiverSendCopy } from "@/app/actions/waiver-send-types";
import { AgencyCheckRow } from "@/app/shop/[shopSlug]/_components/agency-check/AgencyCheckRow";
import {
  OfferSeat,
  type OfferSeatCopy,
} from "@/app/shop/[shopSlug]/trips/[id]/_components/OfferSeat";
import {
  offeredAgoText,
  offerSeatCopy,
} from "@/app/shop/[shopSlug]/trips/[id]/_components/offer-seat-copy";
import { rowTone, type TodayAction } from "@/features/day/today";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { ACTION_KIND_KEYS } from "@/i18n/today-labels";
import { nowDate } from "@/lib/time/clock";
import { crewAwayRowControl } from "./CrewAwayWorkingControl";
import { helpRequestControl } from "./help-request-row";
import { PaymentActionControl, type PaymentActionCopy } from "./PaymentActionControl";
import { paymentActionCopy } from "./payment-action-copy";
import { RentalFitKeepControl } from "./RentalFitKeepControl";
import {
  ResendConfirmationControl,
  type ResendConfirmationCopy,
} from "./ResendConfirmationControl";
import { quietIcon, RowGlyph } from "./row-glyph";
import { rowKey } from "./row-key";
import { SpineRow } from "./SpineRow";
import { rowLine } from "./spine-reading";
import { WaiverSendControl } from "./WaiverSendControl";

export type RowControls = {
  shopSlug: string;
  shopName: string;
  waiverCopy: WaiverSendCopy;
  resendCopy: ResendConfirmationCopy;
  offerCopy: OfferSeatCopy;
  paymentCopy: PaymentActionCopy;
  /** The signed-in staffer: the "working it" tap is never offered about them. */
  readerPersonId?: string;
  t: StaffTranslator;
};

/**
 * The copy and context every row's control needs, composed once per render on the server:
 * the controls are Client Components, so a translator never crosses the boundary.
 */
export function rowControls(
  base: Pick<RowControls, "shopSlug" | "shopName" | "readerPersonId" | "t">,
): RowControls {
  const { t } = base;
  return {
    ...base,
    waiverCopy: waiverSendCopy(t),
    resendCopy: {
      resending: t("today.resendConfirmation.resending"),
      confirmationResent: t("today.resendConfirmation.confirmationResent"),
      confirmationsResent: t("today.resendConfirmation.confirmationsResent"),
      errors: {
        invalid: t("today.resendConfirmation.errors.invalid"),
        noEmail: t("today.resendConfirmation.errors.noEmail"),
        notConfigured: t("today.resendConfirmation.errors.notConfigured"),
        failed: t("today.resendConfirmation.errors.failed"),
      },
    },
    offerCopy: offerSeatCopy(t),
    paymentCopy: paymentActionCopy(t),
  };
}

/**
 * **A spine row's anatomy, owned once**: the glyph, one word of kind, the one
 * sentence at reading size, the one fix. `StationRow` draws a job this way, and
 * so does a desk row that is not a job — a form draft to pick back up, the
 * payments setup row — so every sentence in a list starts on one column in one
 * size. Drawn by hand, the payments row had no glyph and no kind and a 14px
 * grey sentence, a draft's row a kind and no glyph: at 1280 the payments
 * sentence started at the glyph column (x 153) under a Setup row whose
 * sentence starts at 289, and read as that row's continuation (pixel-craft
 * K-317).
 */
/**
 * One job, as a ledger row: its kind as a word in the row's own type, the one
 * sentence saying what is wrong, and the one fix beside it.
 *
 * A row whose fix *performs* something — a waiver send, a wait-list invite, an
 * invoice resend — keeps a real control, because the tap has a consequence. A
 * row whose fix merely navigates becomes the link itself, with the destination
 * named for a screen reader on the stretched overlay and a quiet chevron for
 * everyone else (principle 10, "actions ride on their objects").
 */
export function StationRow({
  action,
  controls,
  closed = true,
  grouped = false,
}: {
  action: TodayAction;
  controls: RowControls;
  /** `false` inside a station's panel, whose own edge closes the list. */
  closed?: boolean;
  /** Under its boat's own heading (`NeedsYouGroups`): the row does not say the boat again. */
  grouped?: boolean;
}) {
  const { t } = controls;
  const performs = Boolean(
    action.waiver ||
      action.resend ||
      action.offer ||
      action.payment?.orderId ||
      action.helpRequest ||
      action.rentalFit,
  );
  // The person, then the sentence, in one line (`SpineRow`); each half its own element.
  const tone = rowTone(action);
  // A row whose subject already is the whole fact carries no detail at all
  // (the desk's two counting rows), so neither the separator nor the second
  // span renders — a dangling " · " is the shape of a sentence that was
  // deleted rather than one that never existed.
  // In the one "Needs you" list a row names its boat itself, on a quiet line
  // under its words. A row about the departure has no person to lead with, so
  // its sentence starts the line and the boat sits under it like every other.
  const sentence = (
    <>
      {action.aboutDeparture ? null : (
        <>
          <span className={action.detail ? "font-medium" : undefined}>
            {action.detail ? action.subject : rowLine(action.subject)}
          </span>
          {action.detail ? (
            <span aria-hidden="true" className="text-muted">
              {" · "}
            </span>
          ) : null}
        </>
      )}
      {action.detail ? (
        <span className={tone === "neutral" ? "text-muted" : undefined}>
          {rowLine(action.detail)}
        </span>
      ) : null}
      {action.departure && !grouped ? (
        <span className="block text-sm text-muted">{action.departure.label}</span>
      ) : null}
    </>
  );
  if (action.helpRequest) {
    return helpRequestControl(action.helpRequest, action.actionLabel, t, {
      leading: <RowGlyph tone={tone} icon={quietIcon(action.kind)} />, // i18n-exempt: object syntax; label uses the message bundle
      kind: t(action.kindLabelKey ?? ACTION_KIND_KEYS[action.kind]),
      tone,
      sentence: <p className="min-w-0 text-base leading-snug">{sentence}</p>,
      closed,
    });
  }
  const control = action.waiver ? (
    <WaiverSendControl
      surface="today"
      bookingIds={action.waiver.bookingIds}
      label={action.actionLabel}
      copy={controls.waiverCopy}
    />
  ) : action.resend ? (
    <ResendConfirmationControl
      bookingIds={action.resend.bookingIds}
      label={action.actionLabel}
      copy={controls.resendCopy}
    />
  ) : action.offer ? (
    <OfferSeat
      formId={`offer-seat-${action.offer.tripId}`}
      tripId={action.offer.tripId}
      interests={[
        {
          interestId: action.offer.interestId,
          name: action.offer.personName,
          email: action.offer.personEmail,
        },
      ]}
      label={t("trips.whoWantsIn.offerSeatToName", { name: action.offer.personName })}
      offeredLabel={
        action.offer.offeredAt
          ? t("trips.whoWantsIn.offeredAgo", {
              time: offeredAgoText(t, action.offer.offeredAt, nowDate()),
            })
          : undefined
      }
      bookingPath={action.offer.bookingPath}
      shopName={controls.shopName}
      tripTitle={action.offer.tripTitle}
      tripWhen={action.offer.tripWhen}
      copy={controls.offerCopy}
    />
  ) : action.payment?.orderId ? (
    <PaymentActionControl
      orderId={action.payment.orderId}
      hostedInvoiceUrl={action.payment.hostedInvoiceUrl ?? null}
      copy={controls.paymentCopy}
    />
  ) : action.agencyCheck && action.agencyCheck.cards.length > 0 ? (
    // **"Check with SSI" beside a card still waiting for its check** (H-20261008-cert-check-extension):
    // drawn only with the browser extension, and then the same check the
    // diver's record runs. Without it this draws nothing and the row's own
    // door to the record is the way to the card, as it always was.
    <AgencyCheckRow
      personId={action.agencyCheck.personId}
      cards={action.agencyCheck.cards}
      align="end"
    />
  ) : action.kind === "crew_away" ? (
    // **"Working it anyway"**, never about the reader.
    crewAwayRowControl(action, controls.t, controls.readerPersonId)
  ) : action.rentalFit ? (
    // **The one row whose fix is the tap itself**: the size
    // is already known, so pointing at the diver's record to retype it would
    // be the surface asking a question it can answer.
    <RentalFitKeepControl
      reservationId={action.rentalFit.reservationId}
      label={t("today.gear.fitConfirmKeep")}
      pendingLabel={t("today.gear.fitConfirmSaving")}
    />
  ) : // **Nothing at all: the row's own tap is its only door** (ADR
  // 20260911-clear-the-deck, the floor's first row). This branch used to
  // render the destination as a word — "Open crew", "Open prep list", "Open
  // guests" — beside a chevron `LedgerRow` was already drawing, which put
  // nine verbs on one screen for nine taps the row itself already answers.
  // The word survives only where it *is* the fix: a waiver send, a wait-list
  // invite, an invoice resend, a help-request hand-off. The name of the
  // destination is still spoken — it is the stretched overlay's `linkLabel`
  // below — so nothing was traded away from a reader who cannot see the
  // chevron.
  null;

  // A row that performs its own fix inline is deliberately not a door: the
  // tap is the control beside it.
  const door =
    performs || !action.href ? undefined : { href: action.href, linkLabel: action.actionLabel };

  return (
    <SpineRow
      tone={tone}
      icon={quietIcon(action.kind)}
      kind={t(action.kindLabelKey ?? ACTION_KIND_KEYS[action.kind])}
      trailing={control}
      closed={closed}
      door={door}
    >
      {sentence}
    </SpineRow>
  );
}

export function StationRows({
  rows,
  controls,
}: {
  rows: readonly TodayAction[];
  controls: RowControls;
}) {
  if (rows.length === 0) return null;
  return (
    // The panel's own edge closes the list: a closing rule its padding above
    // the panel's border was two parallel lines with nothing between them.
    <ul className="mt-4">
      {rows.map((action) => (
        <StationRow key={rowKey(action)} action={action} controls={controls} closed={false} />
      ))}
    </ul>
  );
}

/** One queue row, keyed for `NeedsYouGroups`. */
export function stationRowFor(controls: RowControls) {
  return (action: TodayAction, grouped: boolean) => (
    <StationRow key={rowKey(action)} action={action} controls={controls} grouped={grouped} />
  );
}
