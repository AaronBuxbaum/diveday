"use client";

import { useTranslations } from "next-intl";
import { useActionState, useId, useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { ChoicePill, controlClass, DateField, Field, FormStatus } from "@/components/ui/form";
import { useHydrated } from "@/components/use-hydrated";
import { buyPackageAction, type PackagePurchaseState } from "../actions";

/** One package as the page offers it, every figure already in the diver's words. */
export type PackageOffer = {
  id: string;
  name: string;
  /** "$450", for the pill and the button. */
  priceText: string;
  /**
   * Two or three short facts, one a line: the dives, the price per dive, how long the card lasts.
   */
  facts: readonly string[];
  /** H-20261014-package-dive-is-a tank accounting, shared only when every option says the same. */
  tankNote: string;
};

const INITIAL_STATE: PackagePurchaseState = {};

function OfferChoice({
  offers,
  selectedId,
  onSelect,
  scopeDescriptionId,
}: {
  offers: readonly PackageOffer[];
  selectedId: string;
  onSelect: (id: string) => void;
  scopeDescriptionId?: string;
}) {
  const t = useTranslations();
  const tankNoteId = useId();
  const sharedTankNote =
    offers.length > 0 && offers.every((offer) => offer.tankNote === offers[0]?.tankNote)
      ? offers[0]?.tankNote
      : undefined;
  return (
    <fieldset
      aria-describedby={
        [scopeDescriptionId, sharedTankNote ? tankNoteId : undefined].filter(Boolean).join(" ") ||
        undefined
      }
    >
      <legend className="sr-only">{t("packages.title")}</legend>
      <div className="flex flex-col gap-2">
        {offers.map((offer) => (
          <ChoicePill
            key={offer.id}
            type="radio"
            size="md"
            name="packageId"
            value={offer.id}
            checked={offer.id === selectedId}
            onChange={() => onSelect(offer.id)}
            aside={<span className="font-semibold tabular-nums">{offer.priceText}</span>}
          >
            <span className="block font-semibold">{offer.name}</span>
            <span className="mt-1 block text-base text-muted">
              {offer.facts.map((fact) => (
                <span key={fact} className="block">
                  {fact}
                </span>
              ))}
            </span>
            {sharedTankNote ? null : (
              <span className="mt-1 block text-sm text-muted">{offer.tankNote}</span>
            )}
          </ChoicePill>
        ))}
      </div>
      {sharedTankNote ? (
        <p id={tankNoteId} className="mt-3 text-sm text-muted">
          {sharedTankNote}
        </p>
      ) : null}
    </fieldset>
  );
}

/** Who is paying and, for a gift, who it goes to and when. */
function BuyerFields({
  giving,
  onGivingChange,
  state,
  today,
}: {
  giving: boolean;
  onGivingChange: (giving: boolean) => void;
  state: PackagePurchaseState;
  today: string;
}) {
  const t = useTranslations();
  return (
    <div className="flex flex-col gap-4">
      <ChoicePill
        type="checkbox"
        size="md"
        name="gift"
        value="yes"
        checked={giving}
        onChange={(event) => onGivingChange(event.target.checked)}
      >
        {t("packages.gift.toggle")}
      </ChoicePill>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={giving ? t("packages.gift.yourName") : t("common.name")}>
          <input
            name="name"
            required
            maxLength={120}
            autoComplete="name"
            defaultValue={state.name}
            className={controlClass}
          />
        </Field>
        <Field label={giving ? t("packages.gift.yourEmail") : t("common.email")}>
          <input
            name="email"
            type="email"
            required
            maxLength={200}
            inputMode="email"
            autoComplete="email"
            defaultValue={state.email}
            className={controlClass}
          />
        </Field>
      </div>
      {giving ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("packages.gift.recipientName")}>
            <input
              name="recipientName"
              required
              maxLength={120}
              autoComplete="off"
              defaultValue={state.recipientName}
              className={controlClass}
            />
          </Field>
          <Field label={t("packages.gift.recipientEmail")}>
            <input
              name="recipientEmail"
              type="email"
              required
              maxLength={200}
              inputMode="email"
              autoComplete="off"
              defaultValue={state.recipientEmail}
              className={controlClass}
            />
          </Field>
          <Field label={t("packages.gift.sendOn")}>
            <DateField name="sendOn" required min={today} defaultValue={state.sendOn ?? today} />
          </Field>
        </div>
      ) : null}
    </div>
  );
}

/** Pick a package, say who it is for, and go to Stripe's payment page. */
export function PackagePurchaseForm({
  shopSlug,
  offers,
  scopeDescriptionId,
  today,
  testModeHint,
}: {
  shopSlug: string;
  offers: readonly PackageOffer[];
  scopeDescriptionId?: string;
  /** Today in the shop's zone: the gift email's earliest and default date. */
  today: string;
  testModeHint?: string;
}) {
  const t = useTranslations();
  const [state, formAction] = useActionState(buyPackageAction.bind(null, shopSlug), INITIAL_STATE);
  const [selectedId, setSelectedId] = useState(offers[0]?.id ?? "");
  // After a refusal React resets the form; the pick follows what was posted.
  const [postedId, setPostedId] = useState(state.packageId);
  if (state.packageId !== postedId) {
    setPostedId(state.packageId);
    if (state.packageId) setSelectedId(state.packageId);
  }
  // The flag the e2e suite waits on before it taps Buy, as on the staff forms:
  // the button's price follows the picked package only once React is running.
  const [giving, setGiving] = useState(state.gift === "yes");
  const [postedGift, setPostedGift] = useState(state.gift);
  if (state.gift !== postedGift) {
    setPostedGift(state.gift);
    setGiving(state.gift === "yes");
  }
  const hydrated = useHydrated();
  const selected = offers.find((offer) => offer.id === selectedId) ?? offers[0];
  if (!selected) return null;

  return (
    <form
      action={formAction}
      className="flex flex-col gap-6"
      data-hydrated={hydrated ? "true" : "false"}
    >
      <OfferChoice
        offers={offers}
        selectedId={selected.id}
        onSelect={setSelectedId}
        scopeDescriptionId={scopeDescriptionId}
      />

      <BuyerFields giving={giving} onGivingChange={setGiving} state={state} today={today} />

      <FormStatus>{state.error}</FormStatus>

      <div className="flex flex-col items-start gap-2">
        <SubmitButton pendingLabel={t("packages.buying")} className={buttonClass({})}>
          {t("packages.buy", { amount: selected.priceText })}
        </SubmitButton>
        {testModeHint ? <p className="text-sm text-muted">{testModeHint}</p> : null}
        <p className="text-sm text-muted">
          {giving ? t("packages.gift.afterPaying") : t("packages.afterPaying")}
        </p>
      </div>
    </form>
  );
}
