import type { ReactNode } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import type { DiverRentalFit, RentalFitItem } from "@/db/gear/rental-fit";
import type { DiverMessageKey, DiverTranslator } from "@/i18n/messages";
import { SIZED_RENTAL_KINDS, sizeForRentalItem } from "@/lib/gear/rentals";
import { cachedListFormat } from "@/lib/time/intl-cache";

/**
 * **"Anything changed?"** — the one question a returning diver is asked, and
 * the three facts behind it (ADR 20260904-reef-all-the-way-down, D15 with D19
 * folded in).
 *
 * A diver whose sizes the shop was already holding does not need a settled
 * "Gear and sizes" row they cannot act on. They need to see what is on file and
 * say, in one tap, that none of it moved. So this replaces the gear step
 * (`buildThreadSteps`) rather than sitting beside it, and its primary act is
 * the answer *no*.
 *
 * **Each fact has its own door and its own action**: a partial post to the
 * dense prep form would clear fields the diver never touched. The sizes door
 * opens the form that already owns every size column and posts all of them;
 * the tanks door writes `bookings.wants_nitrox` and nothing else; the contact
 * door writes a name and a phone and never blanks either.
 *
 * **What is deliberately not here**: the crew note and the hotel pickup stay
 * inside Day-of details. The note is the diver's own words, and a
 * confirm-at-a-glance panel is the wrong place to restate it.
 *
 * No drawing, no coral, no motion. Sizes and an emergency contact are
 * safety-adjacent, and Budget rule 8 stands.
 */

/** The sized items' words, diver-side — `RentalFitForm`'s bundle, never the staff map. */
const DIVER_SIZED_ITEM_KEYS: Record<RentalFitItem, DiverMessageKey> = {
  bcd: "rental.itemLabels.bcd",
  wetsuit: "rental.itemLabels.wetsuit",
  boots: "rental.itemLabels.boots",
  fins: "rental.itemLabels.fins",
  weights: "rental.itemLabels.weights",
  drysuit: "rental.itemLabels.drysuit",
  hood: "rental.itemLabels.hood",
  gloves: "rental.itemLabels.gloves",
};

/** The recall sentence's three facts, or nothing. Assembled by the page from `fitConfirmation`. */
export type FitRecall = { staffFullName: string; item: RentalFitItem; size: string };

/**
 * **D14's recall line**, or nothing. Never an inference: the staffer's name, the piece they kept
 * and the size the shop is holding must all be on file, and the size is read off the fit's own
 * column rather than composed here.
 */
export function fitRecallFrom(data: {
  fitConfirmation: { staffFullName: string; item: RentalFitItem } | null;
  rentalFit: Parameters<typeof sizeForRentalItem>[0];
}): FitRecall | null {
  const confirmation = data.fitConfirmation;
  if (!confirmation) return null;
  const size = sizeForRentalItem(data.rentalFit, confirmation.item);
  if (!size) return null;
  return { staffFullName: confirmation.staffFullName, item: confirmation.item, size };
}

function FactRow({
  label,
  value,
  changeWord,
  children,
  footnote,
}: {
  label: string;
  /** What is on file, as nodes: a size or a phone inside it is set whole (K-471). */
  value: ReactNode;
  changeWord: string;
  children: ReactNode;
  /** The recall line, on the row rather than behind its door. */
  footnote?: ReactNode;
}) {
  return (
    <details className="group/fact py-4">
      {/* Every part of the head is phrasing content — `<span>`s and never
          `<p>`s — because `<summary>`'s content model takes phrasing, and a
          paragraph in here is invalid markup browsers silently re-parent. */}
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-3 py-1 select-none [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{label}</span>
          <span className="block text-base text-muted">{value}</span>
          {footnote ? <span className="mt-1 block text-sm text-muted">{footnote}</span> : null}
        </span>
        <span className="shrink-0 text-sm font-medium text-primary">{changeWord}</span>
        <DisclosureCaret className="text-muted group-open/fact:rotate-90" />
      </summary>
      <div className="pt-4">{children}</div>
    </details>
  );
}

type EmergencyContact = { name: string | null; phone: string | null };

function sizesOnFile(fit: DiverRentalFit | null, locale: string, t: DiverTranslator): ReactNode {
  // What the shop is holding, item by item — never a summary the page composed. Each item is set
  // whole and the list breaks only between them: joined into one string, a narrow line ended on
  // "Weights 16" and began the next with "lb".
  const sizes = SIZED_RENTAL_KINDS.map((kind) => {
    const size = sizeForRentalItem(fit, kind);
    return size
      ? t("ready.changesItemWithSize", { item: t(DIVER_SIZED_ITEM_KEYS[kind]), size })
      : null;
  }).filter((part): part is string => part !== null);
  return sizes.length > 0
    ? cachedListFormat(locale, { style: "long", type: "unit" })
        .formatToParts(sizes)
        .map((part) =>
          part.type === "element" ? (
            <span key={part.value} className="whitespace-nowrap">
              {part.value}
            </span>
          ) : (
            part.value
          ),
        )
    : t("rental.ownGear");
}

function contactOnFile(emergencyContact: EmergencyContact, t: DiverTranslator): ReactNode {
  // The phone is set whole — it broke after its last hyphen at 390 (K-471) —
  // and the dot keeps to the name before it, so no line starts with "·".
  const { name: contactName, phone: contactPhone } = emergencyContact;
  return contactName || contactPhone ? (
    <>
      {contactName}
      {contactName && contactPhone ? "\u00a0· " : null}
      {contactPhone ? <span className="whitespace-nowrap">{contactPhone}</span> : null}
    </>
  ) : (
    t("ready.contactNotOnFile")
  );
}

function SaveChange({ t }: { t: DiverTranslator }) {
  return (
    <SubmitButton
      pendingLabel={t("words.busy.saving")}
      className={buttonClass({ variant: "secondary", size: "sm" })}
    >
      {t("ready.saveChange")}
    </SubmitButton>
  );
}

function TanksForm({
  wantsNitrox,
  action,
  t,
}: {
  wantsNitrox: boolean;
  action: (formData: FormData) => void;
  t: DiverTranslator;
}) {
  return (
    <form action={action} className="flex flex-col gap-3 sm:flex-row sm:items-end">
      <Field label={t("ready.tanksLegend")} htmlFor="changed-tanks" className="flex-1">
        <Select
          id="changed-tanks"
          name="nitrox"
          defaultValue={wantsNitrox ? "on" : "air"}
          className={controlClass}
        >
          <option value="air">{t("ready.tanksAir")}</option>
          <option value="on">{t("ready.tanksNitrox")}</option>
        </Select>
      </Field>
      <div>
        <SaveChange t={t} />
      </div>
    </form>
  );
}

/**
 * The waiver's own two fields and its own bounds, deliberately: this writes through the same `recordBookingEmergencyContact`, which never lets a blank overwrite what is on file and takes the two boxes only as a pair (`readEmergencyContact`).
 */
function ContactForm({
  contact,
  action,
  t,
}: {
  contact: EmergencyContact;
  action: (formData: FormData) => void;
  t: DiverTranslator;
}) {
  return (
    <form action={action}>
      <FieldGrid columns={2}>
        <Field
          hint={t("common.optional")}
          label={t("waiver.contactName")}
          htmlFor="changed-contact-name"
        >
          <input
            id="changed-contact-name"
            name="emergencyContactName"
            autoComplete="name"
            maxLength={120}
            defaultValue={contact.name ?? ""}
            className={controlClass}
          />
        </Field>
        <Field
          hint={t("common.optional")}
          label={t("waiver.contactPhone")}
          htmlFor="changed-contact-phone"
        >
          <input
            id="changed-contact-phone"
            name="emergencyContactPhone"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            maxLength={40}
            defaultValue={contact.phone ?? ""}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
      <div className="mt-3">
        <SaveChange t={t} />
      </div>
    </form>
  );
}

export function ChangedFacts({
  t,
  locale,
  fit,
  wantsNitrox,
  offerNitrox,
  emergencyContact,
  fitRecall,
  fitForm,
  actions,
}: {
  t: DiverTranslator;
  /** For the sizes list's own punctuation — `Intl.ListFormat`, through the cache. */
  locale: string;
  fit: DiverRentalFit | null;
  wantsNitrox: boolean;
  /**
   * The shop fills nitrox and this departure may run on it (`nitroxAvailableOn`, re-derived by the
   * page).
   */
  offerNitrox: boolean;
  emergencyContact: EmergencyContact;
  /** D14's recall, or null. Null unless the staffer, the item and the size are all on file. */
  fitRecall: FitRecall | null;
  /** The page's own `<RentalFitForm>` node, already bound to `saveFitFromReady`. */
  fitForm: ReactNode;
  actions: {
    confirm: () => Promise<void>;
    saveTanks: (formData: FormData) => Promise<void>;
    saveContact: (formData: FormData) => Promise<void>;
  };
}) {
  const changeWord = t("ready.changeThis");
  return (
    <div className="divide-y divide-border">
      <FactRow
        label={t("ready.changesSizesLabel")}
        value={sizesOnFile(fit, locale, t)}
        changeWord={changeWord}
        footnote={
          fitRecall
            ? t("ready.fitKeptByCrew", {
                name: fitRecall.staffFullName,
                item: t(DIVER_SIZED_ITEM_KEYS[fitRecall.item]),
                size: fitRecall.size,
              })
            : null
        }
      >
        {fitForm}
      </FactRow>
      {offerNitrox ? (
        <FactRow
          label={t("ready.changesTanksLabel")}
          value={wantsNitrox ? t("ready.tanksNitrox") : t("ready.tanksAir")}
          changeWord={changeWord}
        >
          <TanksForm wantsNitrox={wantsNitrox} action={actions.saveTanks} t={t} />
        </FactRow>
      ) : null}
      <FactRow
        label={t("waiver.emergencyContact")}
        value={contactOnFile(emergencyContact, t)}
        changeWord={changeWord}
      >
        <ContactForm contact={emergencyContact} action={actions.saveContact} t={t} />
      </FactRow>
      <form action={actions.confirm} className="pt-4">
        <SubmitButton pendingLabel={t("words.busy.saving")} className={buttonClass({ size: "sm" })}>
          {t("ready.changesNothing")}
        </SubmitButton>
      </form>
    </div>
  );
}
