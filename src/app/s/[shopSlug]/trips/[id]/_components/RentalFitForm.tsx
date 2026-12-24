"use client";

import { useLocale, useTranslations } from "next-intl";
import { useReducer, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { ChoiceFieldset, ChoicePill } from "@/components/ui/form";
import { InfoHint } from "@/components/ui/InfoHint";
import {
  changeGearPlan,
  type GearPlan,
  type GearPlanEvent,
  gearPlanOf,
  gearRules,
  rentedKindsOf,
} from "@/features/gear/gear-source";
import { RENTABLE_ITEM_TABLE } from "@/lib/gear/rentable-item-table";
import {
  chargedRentalKinds,
  defaultSuitChoice,
  hasAnyRentalPricing,
  nitroxAvailableOn,
  offeredRentableItems,
  offeredSuitChoices,
  quoteRentalFit,
  type RentableItemKind,
  type RentalPricing,
  SUIT_KINDS,
} from "@/lib/gear/rentals";
import { SUIT_CHOICE_TABLE } from "@/lib/gear/suit-choice-table";
import type { ShopCurrency } from "@/lib/money/money";
import { formatMoneyCents } from "@/lib/time/format";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";
import { GearSourceChoice } from "./GearSourceChoice";
import { CourseGearLine, GearStatus } from "./RentalFitParts";
import { ItemPrice, RENTABLE_ITEM_HINT_KEYS, widestItemPrice } from "./RentalItemPrices";
import { RentalSizeFields, type RentalSizeValues } from "./RentalSizeFields";
import type { RentalFit } from "./types";

/** What a pill needs to show its price: a kind the course `fee` includes shows none. */
type PillPrices = {
  pricing: RentalPricing;
  fee: ReadonlySet<RentableItemKind>;
  currency: ShopCurrency;
  widestPrice: ReturnType<typeof widestItemPrice>;
};

function SuitChoices({
  options,
  suit,
  prices: { pricing, fee, currency, widestPrice },
  onChoose,
}: {
  options: ReturnType<typeof offeredSuitChoices>;
  suit: GearPlan["suit"];
  prices: PillPrices;
  onChoose: (choice: GearPlan["suit"]) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const showPricing = hasAnyRentalPricing(pricing);
  return (
    <ChoiceFieldset legend={t("rental.suitLegend")}>
      <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        {options.map((choice) => {
          const kind = SUIT_CHOICE_TABLE[choice].rentedKind;
          // A suit the course fee includes is the fee's: no price beside it.
          const priceCents = kind && !fee.has(kind) ? pricing.perItemCents[kind] : undefined;
          const hintKey = kind ? RENTABLE_ITEM_HINT_KEYS[kind] : undefined;
          const label = t(SUIT_CHOICE_TABLE[choice].labelKey);
          return (
            <ChoicePill
              key={choice}
              type="radio"
              name="suit"
              value={choice}
              checked={suit === choice}
              onChange={() => onChoose(choice)}
              aside={
                hintKey || (showPricing && priceCents !== undefined) ? (
                  <>
                    {hintKey ? (
                      <InfoHint
                        // Named for the piece, not the answer: "What is
                        // Drysuit?" is the question the hint answers.
                        label={t("rental.jargonHintLabel", {
                          item: t(RENTABLE_ITEM_TABLE[kind ?? "drysuit"].labelKey),
                        })}
                        detail={t(hintKey)}
                      />
                    ) : null}
                    {showPricing && priceCents !== undefined ? (
                      <ItemPrice
                        price={formatMoneyCents(priceCents, currency, locale)}
                        widest={widestPrice}
                      />
                    ) : null}
                  </>
                ) : undefined
              }
            >
              {label}
            </ChoicePill>
          );
        })}
      </div>
    </ChoiceFieldset>
  );
}

function GearTicks({
  items,
  kinds,
  prices: { pricing, fee, currency, widestPrice },
  onTick,
}: {
  items: ReturnType<typeof offeredRentableItems>;
  kinds: ReadonlySet<RentableItemKind>;
  prices: PillPrices;
  onTick: (kind: RentableItemKind, on: boolean) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const showPricing = hasAnyRentalPricing(pricing);
  return (
    <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
      {items.map(({ kind, name }) => {
        const priceCents = fee.has(kind) ? undefined : pricing.perItemCents[kind];
        const hintKey = RENTABLE_ITEM_HINT_KEYS[kind];
        const itemLabel = t(RENTABLE_ITEM_TABLE[kind].labelKey);
        return (
          // The hint sits *outside* the `<label>` — the pill's `aside`: a label's text is
          // the checkbox's accessible name, and clicking a control nested inside one
          // toggles the box underneath it.
          <ChoicePill
            key={name}
            type="checkbox"
            name={name}
            checked={kinds.has(kind)}
            onChange={(event) => onTick(kind, event.target.checked)}
            aside={
              <>
                {hintKey ? (
                  <InfoHint
                    label={t("rental.jargonHintLabel", { item: itemLabel })}
                    detail={t(hintKey)}
                  />
                ) : null}
                {showPricing && priceCents !== undefined ? (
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

// One line: the set price the diver pays, said as the set price, with no
// struck-through list price and no green savings line. The set-price math is
// unchanged (H-20260724-initial-gear-policy-sizing).
function RentalEstimate({
  quote,
  currency,
}: {
  quote: ReturnType<typeof quoteRentalFit>;
  currency: ShopCurrency;
}) {
  const t = useTranslations();
  const locale = useLocale();
  if (quote.subtotalCents <= 0) return null;
  return (
    <p className="mt-3 text-sm">
      {quote.unpricedKinds.length > 0
        ? t("rental.estimatedRentalWithExtras", {
            price: formatMoneyCents(quote.subtotalCents, currency, locale),
          })
        : quote.setSavingsCents > 0
          ? t("rental.estimatedRentalFullSet", {
              price: formatMoneyCents(quote.subtotalCents, currency, locale),
            })
          : t("rental.estimatedRental", {
              price: formatMoneyCents(quote.subtotalCents, currency, locale),
            })}{" "}
      {t("rental.confirmAtDock")}
    </p>
  );
}

function NitroxRequest({
  requested,
  onChange,
  cardVerified,
  cardOnFile,
  prices: { pricing, currency },
}: {
  requested: boolean;
  onChange: (requested: boolean) => void;
  cardVerified: boolean;
  cardOnFile: boolean;
  prices: PillPrices;
}) {
  const t = useTranslations();
  const locale = useLocale();
  return (
    <ChoiceFieldset legend={t("rental.nitroxLegend")}>
      <ChoicePill
        type="checkbox"
        name="nitrox"
        checked={requested}
        onChange={(event) => onChange(event.target.checked)}
      >
        {pricing.nitroxCents !== null
          ? t("rental.nitroxReserveWithPrice", {
              price: formatMoneyCents(pricing.nitroxCents, currency, locale),
            })
          : t("rental.nitroxReserveNoPrice")}
      </ChoicePill>
      {requested && (cardVerified || cardOnFile) ? (
        <p className="mt-2 text-sm text-muted">
          {t(cardVerified ? "rental.nitroxVerifiedNote" : "rental.nitroxCardOnFile")}
        </p>
      ) : null}
    </ChoiceFieldset>
  );
}

type RentalFitFormProps = {
  action: (formData: FormData) => void;
  rentalFit: RentalFit;
  rentalItems: string[];
  /**
   * The course this departure teaches, or null on an ordinary charter — read for whether it may run
   * on enriched air (`nitroxAvailableOn`), the same gate the booking page's gear fields use, and
   * which rental kinds its fee includes, whose sizes are asked with no price.
   */
  course: {
    nitroxCompatible: boolean;
    includedRentalKinds?: readonly RentableItemKind[];
    includedPersonalGear?: readonly CoursePersonalGear[];
  } | null;
  pricing: RentalPricing;
  wantsNitrox: boolean;
  nitroxCardVerified: boolean;
  /** A live nitrox card exists for this diver, sighted or not. */
  nitroxCardOnFile?: boolean;
  /**
   * The page is offering a nitrox card disclosure in the certification checklist above this row.
   */
  nitroxCardEntryOffered?: boolean;
  plannedDives: number;
  saved: boolean;
  /**
   * The shop's currency for the rental quote — a list price, so it follows `shops.currency` (docs
   * ADR 20260731-shop-currency).
   */
  currency: ShopCurrency;
};

/** What the diver is planning to rent: the kinds and sizes ticked so far, over what the shop and the course offer. */
function useKitPlan({
  rentalFit,
  rentalItems,
  course,
}: Pick<RentalFitFormProps, "rentalFit" | "rentalItems" | "course">) {
  const included = course?.includedRentalKinds ?? [];
  const includesGear = included.length > 0;
  const fee = new Set(included);
  const offered = offeredRentableItems(rentalItems, included);
  const offers = new Set(offered.map((item) => item.kind));
  // The suit is one choice of four rather than two of the ticks
  // (H-20260916-rental-fit-describe-shop): a diver dives one suit, and has to be able to say a
  // drysuit is their own.
  const storedSuit = defaultSuitChoice(rentalFit, rentalItems);
  const suitOptions = offeredSuitChoices(rentalItems, storedSuit);
  const ticked = offered.filter((item) => !SUIT_KINDS.has(item.kind));
  const rules = gearRules({ ticked, fee, suitOptions, storedSuit });
  const [plan, changePlan] = useReducer(
    (current: GearPlan, event: GearPlanEvent) => changeGearPlan(rules, current, event),
    null,
    () =>
      gearPlanOf(
        rules,
        new Set(
          ticked
            // On a course with gear in its fee, a student with no fit on file starts from what the
            // fee includes: nothing they would pay for is assumed.
            .filter(
              (item) =>
                rentalFit?.[item.field] ?? (includesGear ? fee.has(item.kind) : item.defaultRented),
            )
            .map((item) => item.kind),
        ),
        storedSuit,
      ),
  );
  const rentedKinds = rentedKindsOf(plan);
  // Trimmed to match `optionsWithStored`, which compares a trimmed value against the grid.
  const [sizes, setSizes] = useState<RentalSizeValues>(() => ({
    bcd: (rentalFit?.bcdSize ?? "").trim(),
    wetsuit: (rentalFit?.wetsuitSize ?? "").trim(),
    drysuit: (rentalFit?.drysuitSize ?? "").trim(),
    fin: rentalFit?.finSize ?? "",
    boot: rentalFit?.bootSize ?? "",
  }));

  const bcdOk = !rentedKinds.has("bcd") || !!sizes.bcd;
  const wetsuitOk = !rentedKinds.has("wetsuit") || !!sizes.wetsuit;
  const drysuitOk = !rentedKinds.has("drysuit") || !!sizes.drysuit;
  const confirmed = rentedKinds.size > 0 && bcdOk && wetsuitOk && drysuitOk;
  return {
    included,
    fee,
    offered,
    offers,
    ticked,
    suitOptions,
    plan,
    changePlan,
    rentedKinds,
    sizes,
    setSizes,
    confirmed,
  };
}

/** The diver's rental-fit capture — the action of `/ready`'s "Gear and setup" checklist row. */
export function RentalFitForm({
  action,
  rentalFit,
  rentalItems,
  course,
  pricing,
  wantsNitrox,
  nitroxCardVerified,
  nitroxCardOnFile = false,
  nitroxCardEntryOffered = false,
  plannedDives,
  saved,
  currency,
}: RentalFitFormProps) {
  const t = useTranslations();
  const locale = useLocale();
  const personal = course?.includedPersonalGear ?? [];
  const kit = useKitPlan({ rentalFit, rentalItems, course });
  const {
    included,
    fee,
    offered,
    offers,
    ticked,
    suitOptions,
    plan,
    changePlan,
    rentedKinds,
    sizes,
    setSizes,
  } = kit;
  const includesGear = included.length > 0;
  const { suit, kinds: tickedKinds } = plan;
  // What the shop may charge for: everything on offer the course fee leaves out.
  const priced = offered.filter((item) => !fee.has(item.kind));
  const nitroxOffered = nitroxAvailableOn(rentalItems, course);
  const showPricing = hasAnyRentalPricing(pricing);
  const prices = {
    pricing,
    fee,
    currency,
    widestPrice: widestItemPrice(priced, pricing, currency, locale),
  };

  const [nitroxRequested, setNitroxRequested] = useState(wantsNitrox);
  /**
   * While the page offers the card disclosure this box is hidden, unless the diver already asked: an
   * absent box saves as `wantsNitrox: false`, which would erase a request already on the trip.
   */
  const nitroxHidden = nitroxCardEntryOffered && !wantsNitrox;
  // Follow the controls, rather than the saved profile, so the estimate is useful before a diver
  // commits their changes.
  const quote = quoteRentalFit(pricing, {
    rentedKinds: chargedRentalKinds([...rentedKinds], included),
    offeredKinds: priced.map((item) => item.kind),
    wantsNitrox: nitroxOffered && nitroxRequested,
    plannedDives,
  });
  return (
    // No card and no elevation, and it is not a preference: a rental fit reserves nothing
    // (docs/product/glossary.md — DiveDay tracks no equipment inventory, so a fit is never evidence
    // and never replaces the dock-side check), while the checklist rows above it carry things that
    // actually gate a diver.
    <div className="text-start">
      <GearStatus rented={rentedKinds.size} confirmed={kit.confirmed} />

      {saved ? (
        <p
          role="status"
          className="mt-3 rounded-lg bg-success-tint px-3 py-2 text-sm font-medium text-success-strong"
        >
          {t("rental.savedNote")}
        </p>
      ) : null}
      {includesGear || personal.length > 0 ? (
        <CourseGearLine included={included} personal={personal} />
      ) : null}
      <form action={action} className="mt-4 flex flex-col gap-4">
        {includesGear ? null : (
          <GearSourceChoice
            value={plan.source}
            onChange={(source) => changePlan({ type: "sourceAnswered", source })}
          />
        )}
        <SuitChoices
          options={suitOptions}
          suit={suit}
          prices={prices}
          onChoose={(choice) => changePlan({ type: "suitChosen", suit: choice })}
        />
        {ticked.length > 0 ? (
          <ChoiceFieldset legend={t("rental.whatToPlan")}>
            <GearTicks
              items={ticked}
              kinds={tickedKinds}
              prices={prices}
              onTick={(kind, on) => changePlan({ type: "kindTicked", kind, on })}
            />
            {showPricing || includesGear ? null : (
              <p className="mt-2 text-sm text-muted">{t("rental.askWhatsIncluded")}</p>
            )}
            {showPricing && !includesGear ? (
              <RentalEstimate quote={quote} currency={currency} />
            ) : null}
          </ChoiceFieldset>
        ) : null}

        {nitroxOffered && !nitroxHidden ? (
          <NitroxRequest
            requested={nitroxRequested}
            onChange={setNitroxRequested}
            cardVerified={nitroxCardVerified}
            cardOnFile={nitroxCardOnFile}
            prices={prices}
          />
        ) : null}

        <RentalSizeFields
          offers={offers}
          includedBoots={personal.includes("boots")}
          rentalFit={rentalFit}
          suit={suit}
          sizes={sizes}
          onSize={(field, value) => setSizes((current) => ({ ...current, [field]: value }))}
        />
        <div>
          <SubmitButton
            pendingLabel={t("rental.savingFit")}
            // The gear step's one action, as every step's is.
            className={buttonClass({ variant: "primary" })}
          >
            {t("rental.saveFit")}
          </SubmitButton>
        </div>
      </form>
    </div>
  );
}
