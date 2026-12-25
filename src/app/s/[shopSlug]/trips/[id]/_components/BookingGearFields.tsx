"use client";

import { useLocale, useTranslations } from "next-intl";
import { ChoicePill, ChoiceRow } from "@/components/ui/form";
import { InfoHint } from "@/components/ui/InfoHint";
import {
  type GearChoice,
  type GearTerms,
  gearOffer,
  quoteGear,
} from "@/features/bookings/booking-party";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { RENTABLE_ITEM_TABLE } from "@/lib/gear/rentable-item-table";
import { hasAnyRentalPricing, type RentableItemKind, type RentalPricing } from "@/lib/gear/rentals";
import type { ShopCurrency } from "@/lib/money/money";
import { formatMoneyCents } from "@/lib/time/format";
import {
  ItemPrice,
  RENTABLE_ITEM_HINT_KEYS,
  RentalQuoteAmount,
  widestItemPrice,
} from "./RentalItemPrices";

/** One diver, one suit (H-20260916-rental-fit-describe-shop): ticking one suit unticks the other, so the quote never charges for two. */
function withKind(kinds: ReadonlySet<RentableItemKind>, kind: RentableItemKind, on: boolean) {
  const next = new Set(kinds);
  if (!on) next.delete(kind);
  else {
    next.add(kind);
    if (kind === "wetsuit") next.delete("drysuit");
    if (kind === "drysuit") next.delete("wetsuit");
  }
  return next;
}

function GearPills({
  index,
  offered,
  kinds,
  onChange,
  pricing,
  currency,
}: {
  index: number;
  offered: ReturnType<typeof gearOffer>["offered"];
  kinds: ReadonlySet<RentableItemKind>;
  onChange: (kinds: ReadonlySet<RentableItemKind>) => void;
  pricing: RentalPricing;
  currency: ShopCurrency;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const widestPrice = widestItemPrice(offered, pricing, currency, locale);
  return (
    <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
      {offered.map(({ kind, name }) => {
        const priceCents = pricing.perItemCents[kind];
        const hintKey = RENTABLE_ITEM_HINT_KEYS[kind];
        const itemLabel = t(RENTABLE_ITEM_TABLE[kind].labelKey);
        return (
          // The hint stays outside the `<label>`, in the pill's
          // `aside` — see the same shape in `RentalFitForm` for why.
          <ChoicePill
            key={name}
            type="checkbox"
            name={`gear-${index}-${name}`}
            checked={kinds.has(kind)}
            onChange={(event) => onChange(withKind(kinds, kind, event.target.checked))}
            aside={
              <>
                {hintKey ? (
                  <InfoHint
                    label={t("rental.jargonHintLabel", { item: itemLabel })}
                    detail={t(hintKey)}
                  />
                ) : null}
                {priceCents !== undefined ? (
                  <ItemPrice
                    price={formatMoneyCents(priceCents, currency, locale)}
                    widest={widestPrice}
                  />
                ) : null}
              </>
            }
          >
            {itemLabel}
          </ChoicePill>
        );
      })}
    </div>
  );
}

function GearTotal({
  quote,
  currency,
}: {
  quote: ReturnType<typeof quoteGear>;
  currency: ShopCurrency;
}) {
  const t = useTranslations();
  const locale = useLocale();
  if (quote.subtotalCents <= 0) return null;
  return (
    <p className="mt-2 text-sm tabular-nums">
      <RentalQuoteAmount
        totalLabel={t("bookingGear.gearTotal", {
          price: formatMoneyCents(quote.subtotalCents, currency, locale),
        })}
        beforeDiscountLabel={t("rental.beforeDiscountLabel")}
        struckPrice={
          quote.setSavingsCents > 0
            ? formatMoneyCents(quote.listSubtotalCents, currency, locale)
            : null
        }
      />
      {quote.setSavingsCents > 0 ? (
        <span // `-strong`: this line sits inside the sunken price box, where the
          // raw hue measures 4.36:1.
          className="mt-1 block font-medium text-success-strong"
        >
          {t("rental.fullSetSavings", {
            price: formatMoneyCents(quote.setSavingsCents, currency, locale),
          })}
        </span>
      ) : null}
    </p>
  );
}

/**
 * The checkout-time gear picker for one party member — checkboxes and a live quote, always at a
 * size the diver already committed to renting. Reuses `quoteRentalFit` so this estimate and the
 * checkout charge agree exactly (docs ADR 20260801-checkout-upsells-rental-gear).
 */
export function BookingGearFields({
  index,
  showDiverLabel,
  terms,
  currency,
  participantType = "diver",
  choice,
  onChange,
  asLastTime = false,
}: {
  /** This party member's slot, 0-based — drives the `gear-${index}-*` / `nitrox-${index}` field names `bookSpot` parses. */
  index: number;
  /** Show "Diver N's gear" instead of the plain heading, once the party grows past one. */
  showDiverLabel: boolean;
  terms: GearTerms;
  currency: ShopCurrency;
  /**
   * Whose seat this is (ADR 20261007-participant-types): a snorkeler is offered the surface kit
   * only and never a nitrox fill.
   */
  participantType?: ParticipantType;
  choice: GearChoice;
  onChange: (choice: GearChoice) => void;
  /** The seat started from the known diver's last trip, and says so while its step is open. */
  asLastTime?: boolean;
}) {
  const t = useTranslations();
  const { pricing } = terms;
  const gearIncluded = (terms.course?.includedRentalKinds.length ?? 0) > 0;
  const { offered, nitroxOffered } = gearOffer(terms, participantType);
  const quote = quoteGear(terms, participantType, choice);
  const setNitrox = (nitrox: boolean) => onChange({ ...choice, nitrox });

  if (!hasAnyRentalPricing(pricing) || (offered.length === 0 && !nitroxOffered)) return null;

  if (gearIncluded) {
    // Nothing to rent, so no "Need rental gear?" and no gear total: the step
    // is the nitrox box alone, priced in its own label.
    return (
      <div className="rise-in border-t border-border pt-4">
        <fieldset>
          <legend className="text-sm font-semibold text-muted">
            {showDiverLabel
              ? t("bookingGear.diverNHeading", { number: index + 1 })
              : t("rental.nitroxLegend")}
          </legend>
          <NitroxPill
            index={index}
            checked={choice.nitrox}
            onChange={setNitrox}
            pricing={pricing}
            currency={currency}
            className="mt-1"
          />
        </fieldset>
      </div>
    );
  }

  return (
    // A step of one sheet, not a box inside the booking card's box (ADR 20260827-the-divers-thread,
    // decision 2).
    <div className="rise-in border-t border-border pt-4">
      <fieldset>
        <legend className="text-sm font-semibold text-muted">
          {showDiverLabel
            ? t("bookingGear.diverNHeading", { number: index + 1 })
            : t("bookingGear.heading")}
        </legend>
        <ChoiceRow
          type="checkbox"
          checked={choice.wantsGear}
          onChange={(event) =>
            // Turning the question back off clears the picks outright, so a subtotal from a moment
            // ago can never survive as a charge the diver can no longer see.
            onChange(
              event.target.checked
                ? { ...choice, wantsGear: true }
                : { wantsGear: false, kinds: new Set(), nitrox: false },
            )
          }
          className="mt-1 text-sm font-medium"
        >
          {t("bookingGear.needGear")}
        </ChoiceRow>
        <p className="mt-1 text-sm text-muted">
          {choice.wantsGear ? t("bookingGear.introBody") : t("bookingGear.skipBody")}
        </p>
        {choice.wantsGear && asLastTime ? (
          <p className="mt-1 text-sm text-muted">{t("bookingGear.asLastTime")}</p>
        ) : null}
        {!choice.wantsGear ? null : (
          <>
            {offered.length > 0 ? (
              <GearPills
                index={index}
                offered={offered}
                kinds={choice.kinds}
                onChange={(kinds) => onChange({ ...choice, kinds })}
                pricing={pricing}
                currency={currency}
              />
            ) : null}
            {nitroxOffered ? (
              <NitroxPill
                index={index}
                checked={choice.nitrox}
                onChange={setNitrox}
                pricing={pricing}
                currency={currency}
                className="mt-3"
              />
            ) : null}
            <GearTotal quote={quote} currency={currency} />
          </>
        )}
      </fieldset>
    </div>
  );
}

/** The nitrox request, with what a dive of it costs when the shop prices it online. */
function NitroxPill({
  index,
  checked,
  onChange,
  pricing,
  currency,
  className,
}: {
  index: number;
  checked: boolean;
  onChange: (checked: boolean) => void;
  pricing: RentalPricing;
  currency: ShopCurrency;
  className: string;
}) {
  const t = useTranslations();
  const locale = useLocale();
  return (
    <ChoicePill
      type="checkbox"
      name={`nitrox-${index}`}
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
      className={className}
      aside={
        <InfoHint
          label={t("rental.jargonHintLabel", { item: t("rental.nitroxLegend") })}
          detail={t("rental.jargonHints.nitrox")}
        />
      }
    >
      {pricing.nitroxCents !== null
        ? t("rental.nitroxReserveWithPrice", {
            price: formatMoneyCents(pricing.nitroxCents, currency, locale),
          })
        : t("rental.nitroxReserveNoPrice")}
    </ChoicePill>
  );
}
