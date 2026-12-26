import Link from "next/link";
import { AddPanel } from "@/components/AddPanel";
import { KeepTypedOnRefusal } from "@/components/KeepTypedOnRefusal";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { FormStatus } from "@/components/ui/form";
import type { ShopSurface } from "@/features/accounts/session";
import { getCounterRentalNewPage } from "@/features/gear/counter-rental-new-page";
import { gearItemKindLabel, tankFillOptions } from "@/i18n/gear-labels";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { DiverLocale } from "@/i18n/settings";
import type { StaffTranslator } from "@/i18n/staff-messages";
import {
  checkCounterRentalWindow,
  counterRentalCardRefusal,
  counterRentalCardSummary,
  counterRentalCoreKinds,
  counterRentalDays,
  counterRentalLineCents,
  isLifeSupportKind,
} from "@/lib/gear/counter-rentals";
import { GEAR_KIND_ORDER, type GearItemKind, gearServiceKeepsUnitBack } from "@/lib/gear/gear";
import { currencyFractionDigits, minorToMajor, toShopCurrency } from "@/lib/money/money";
import { isMinorOnDate } from "@/lib/people/age";
import { addPanelCloseHref, addPanelOpen } from "@/lib/platform/add-panel";
import { settingsFragmentHref } from "@/lib/platform/settings-fragments";
import { STAFF_DESTINATION_LABEL_KEYS } from "@/lib/platform/staff-destinations";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { calendarDateInTimezone, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { InvoiceAddressFields } from "../../../orders/_components/InvoiceAddressFields";
import { CounterRentalWaiverLine } from "../../_components/CounterRentalWaiverLine";
import { createCounterRentalAction } from "../actions";
import { RENT_OUT_NOTICES as NOTICES } from "../rent-out-notices";
import { COUNTER_RENTAL_FORM, counterRentalDraftScope, RENT_OUT_PANEL } from "../rental-form";
import { CounterRentalCart, type PaymentChoice, type PickerUnit } from "./CounterRentalCart";
import { o2CleanWarning } from "./counter-rental-cart-words";
import { RentalCardSeen } from "./RentalCardSeen";
import { RentalPersonStep } from "./RentalPersonStep";
import { RentalWindowFields } from "./RentalWindowFields";
import { rentalWindowStatus } from "./rental-window-status";

const CART_WORDS = [
  "counterRentals.new.gearHeading",
  "counterRentals.new.kindsAria",
  "counterRentals.new.filterLabel",
  "counterRentals.new.clearFilter",
  "counterRentals.new.noMatches",
  "counterRentals.new.pickedHeading",
  "counterRentals.new.billEmpty",
  "counterRentals.new.inSet",
  "counterRentals.new.setPrice",
  "counterRentals.new.total",
  "counterRentals.new.pay.heading",
  "counterRentals.new.items",
  "counterRentals.new.submit",
  "counterRentals.new.submitting",
  "counterRentals.new.review",
  "counterRentals.new.fillLabel",
  "counterRentals.new.fillHint",
  "counterRentals.new.fillUnavailable",
  "counterRentals.new.fillRetained",
] as const;

/** What the register's URL carries into its rent-out panel (`/gear?add=rental`). */
export type RentOutSearch = {
  /** `rental` opens the panel (`RENT_OUT_PANEL`). */
  add?: string;
  personId?: string;
  q?: string;
  from?: string;
  until?: string;
  notice?: string;
  unit?: string;
};

/** The register's whole URL: its own reading, and the rent-out panel's. */
export type RegisterSearch = RentOutSearch &
  Partial<Record<"notice" | "page" | "kind" | "view" | "undoId" | "find", string>>;

/** The panel's own URL keys, which closing it drops. */
const RENT_OUT_KEYS = ["personId", "q", "from", "until", "unit"] as const;

/** Whether the register's URL has its rent-out panel open. */
export function rentOutOpen(search: RentOutSearch): boolean {
  return addPanelOpen(search.add, RENT_OUT_PANEL);
}

/**
 * The register's rent-out panel in its shell: closed, it renders nothing and
 * reads nothing; closing it lands on the register as it was read.
 */
export function RegisterRentOutPanel(props: {
  surface: ShopSurface;
  shopSlug: string;
  search: RentOutSearch;
  t: StaffTranslator;
  locale: DiverLocale;
}) {
  const { shopSlug, search, t } = props;
  return (
    <AddPanel
      open={rentOutOpen(search)}
      title={t("counterRentals.new.title")}
      closeHref={addPanelCloseHref(shopPath(shopSlug, "gear"), search, RENT_OUT_KEYS)}
      closeLabel={t("shared.addPanel.close")}
    >
      <RentOutPanel {...props} />
    </AddPanel>
  );
}

/**
 * **Rent out** — lend units from the register to somebody who is not on a boat (ADR
 * 20260815-minimal-gear-register). Any staff may rent gear out
 * (H-20260724-initial-gear-policy-sizing).
 */
async function RentOutPanel({
  surface: { session, db, shop },
  shopSlug,
  search,
  t,
  locale,
}: {
  surface: ShopSurface;
  shopSlug: string;
  search: RentOutSearch;
  t: StaffTranslator;
  locale: DiverLocale;
}) {
  const todayLocal = calendarDateInTimezone(nowDate(), shop.timezone);

  const personId = uuidParam(search.personId);
  const keptScope = counterRentalDraftScope(shopSlug, session.user.personId, personId);
  const query = search.q?.trim() ?? "";
  const from = search.from && isValidCalendarDate(search.from) ? search.from : todayLocal;
  const until = search.until && isValidCalendarDate(search.until) ? search.until : from;
  const windowRefusal = checkCounterRentalWindow({ from, until, todayLocal });

  const noticeUnitId = uuidParam(search.unit);
  // The URL carries a unit id, never words: the label is this shop's own, and
  // an id that is not one falls back to the unnamed line. The waiver standing
  // is informing only, never a gate (H-20261008-counter-rental-waiver-informs).
  const page = await getCounterRentalNewPage(db, shop, {
    actorPersonId: session.user.personId,
    personId,
    query,
    noticeUnitId,
    window: { from, until, todayLocal },
    windowRefused: Boolean(windowRefusal),
  });
  const { person, matches, cards, noticeUnit, waivers, units } = page;

  const notice = noticeFromParam(search.notice, NOTICES);
  const noticeText = notice
    ? notice.named && noticeUnit
      ? t(notice.named, { label: noticeUnit })
      : t(notice.key, notice.values)
    : undefined;
  const whoNotice = notice?.step === "who" || !person ? noticeText : undefined;
  const rentNotice = person && notice?.step === "rent" ? noticeText : undefined;
  // A refusal of the rent step brings the bill back as it was sent; any other answer forgets it.
  const rentRefused =
    notice?.tone !== "success" &&
    (rentNotice !== undefined ||
      search.notice === "not-certified" ||
      search.notice === "no-drysuit-card");

  const cardRefused = Boolean(
    person && notice?.tone !== "success" && search.notice?.startsWith("card-"),
  );

  const days = counterRentalDays(from, until);
  const cardSummary = cards ? counterRentalCardSummary(cards) : null;
  return (
    <div className="space-y-10">
      <RentalPersonStep
        t={t}
        shopSlug={shopSlug}
        person={person}
        query={query}
        matches={matches}
        from={from}
        until={until}
        whoNotice={whoNotice}
        whoTone={notice?.tone}
        cards={
          person ? (
            <>
              {cardSummary ? (
                <RentalCardSeen
                  t={t}
                  personId={person.id}
                  from={from}
                  until={until}
                  summary={cardSummary}
                  minor={Boolean(person.dateOfBirth && isMinorOnDate(person.dateOfBirth, from))}
                  refused={cardRefused}
                  keptScope={keptScope}
                  drysuitOnOffer={units.some((unit) => unit.kind === "drysuit")}
                />
              ) : null}
              <CounterRentalWaiverLine
                t={t}
                status={waivers?.get(person.id)}
                personId={person.id}
                shopSlug={shopSlug}
                locale={locale}
                timezone={shop.timezone}
                className="mt-3"
              />
            </>
          ) : null
        }
      />

      {person ? (
        <SectionCard title={t("counterRentals.new.whenHeading")}>
          <RentalWindowFields
            personId={person.id}
            from={from}
            until={until}
            todayLocal={todayLocal}
            fromLabel={t("counterRentals.new.fromLabel")}
            untilLabel={t("counterRentals.new.untilLabel")}
            status={rentalWindowStatus(t, windowRefusal, days)}
          />
        </SectionCard>
      ) : null}

      {person && !windowRefusal ? (
        <RentStep
          person={person}
          page={page}
          shop={shop}
          from={from}
          until={until}
          days={days}
          notice={rentNotice}
          refusal={
            rentRefused
              ? {
                  code: search.notice ?? "",
                  unitId: noticeUnitId ?? null,
                  message: noticeText ?? "",
                }
              : null
          }
          keptScope={keptScope}
          shopSlug={shopSlug}
          t={t}
          locale={locale}
        />
      ) : null}
    </div>
  );
}

/**
 * Each unit judged as the action will judge it: the card rule for its kind, then its service
 * record read on the window's last day.
 */
function pickerUnit(
  unit: NewRentalPage["units"][number],
  { t, cards, price }: { t: StaffTranslator; cards: NewRentalPage["cards"]; price: string },
): PickerUnit & { order: number } {
  const flagged = gearServiceKeepsUnitBack(unit);
  const cardRefusal = cards ? counterRentalCardRefusal([unit.kind], cards) : null;
  const blocked = unit.unavailable
    ? t(
        unit.unavailable === "unit_out_of_service"
          ? "counterRentals.new.unitOutOfService"
          : "counterRentals.new.unitUnavailable",
      )
    : cardRefusal
      ? t(
          cardRefusal === "no_drysuit_card"
            ? "counterRentals.new.unitNeedsDrysuitCard"
            : "counterRentals.new.unitNeedsCard",
        )
      : flagged && isLifeSupportKind(unit.kind)
        ? t("counterRentals.new.unitNeedsService")
        : null;
  return {
    id: unit.id,
    kind: unit.kind,
    label: unit.label,
    size: unit.size,
    care: [
      unit.serviceState.state === "overdue" ? t("gear.prep.optionServiceOverdue") : null,
      unit.serviceConcern ? t("gear.prep.optionServiceConcern") : null,
      unit.serviceState.state === "due_soon" ? t("gear.prep.optionServiceDueSoon") : null,
    ].filter((word): word is string => word !== null),
    blocked,
    confirmLabel:
      flagged && !blocked ? t("counterRentals.new.lendAnyway", { label: unit.label }) : null,
    price,
    priceAria: t("counterRentals.new.priceAria", { label: unit.label }),
    removeAria: t("counterRentals.new.removeAria", { label: unit.label }),
    fillAria: unit.kind === "tank" ? t("counterRentals.new.fillAria", { label: unit.label }) : null,
    o2CleanWarning: o2CleanWarning(t, unit.label, unit.o2Clean),
    order: blocked ? 2 : flagged ? 1 : 0,
  };
}

type NewRentalPage = Awaited<ReturnType<typeof getCounterRentalNewPage>>;

function paymentChoices(t: StaffTranslator, invoiceOffered: boolean): PaymentChoice[] {
  const recorded = t("counterRentals.new.pay.recorded");
  return [
    { value: "cash", label: t("counterRentals.new.pay.cash"), hint: recorded },
    { value: "card_machine", label: t("counterRentals.new.pay.cardMachine"), hint: recorded },
    ...(invoiceOffered
      ? [
          {
            value: "invoice" as const,
            label: t("counterRentals.new.pay.invoice"),
            hint: t("counterRentals.new.pay.invoiceHint"),
          },
        ]
      : []),
    { value: "none", label: t("counterRentals.new.pay.none") },
  ];
}

function ConnectPayments({ shopSlug, t }: { shopSlug: string; t: StaffTranslator }) {
  return (
    <>
      {t("counterRentals.new.pay.connect")}{" "}
      <Link
        href={settingsFragmentHref(shopSlug, "stripe")}
        className={buttonClass({ variant: "link", size: "sm", flush: true })}
      >
        {t("counterRentals.new.pay.connectLink")}
      </Link>
    </>
  );
}

function NothingToRent({
  fleetSize,
  shopSlug,
  notice,
  t,
}: {
  fleetSize: number;
  shopSlug: string;
  notice: string | undefined;
  t: StaffTranslator;
}) {
  return (
    <SectionCard title={t("counterRentals.new.gearHeading")}>
      {fleetSize === 0 ? (
        <p className="text-sm text-muted">
          {t("counterRentals.new.noFleet")}{" "}
          <Link
            href={shopPath(shopSlug, "gear")}
            className={buttonClass({ variant: "link", size: "sm", flush: true })}
          >
            {t(STAFF_DESTINATION_LABEL_KEYS.gear)}
          </Link>
        </p>
      ) : (
        <p className="text-sm text-muted">{t("counterRentals.new.noUnits")}</p>
      )}
      <FormStatus tone="danger">{notice}</FormStatus>
    </SectionCard>
  );
}

function RentStep({
  person,
  page,
  shop,
  from,
  until,
  days,
  notice,
  refusal,
  keptScope,
  shopSlug,
  t,
  locale,
}: {
  person: NonNullable<NewRentalPage["person"]>;
  page: NewRentalPage;
  shop: ShopSurface["shop"];
  from: string;
  until: string;
  days: number;
  notice: string | undefined;
  refusal: { code: string; unitId: string | null; message: string } | null;
  keptScope: string;
  shopSlug: string;
  t: StaffTranslator;
  locale: DiverLocale;
}) {
  const { fleetSize, cards, nitroxCard, units } = page;
  const { invoice: canInvoice, manageOrders: canManageOrders, paymentsReady } = page.can;
  const currency = toShopCurrency(shop.currency);
  const digits = currencyFractionDigits(currency);
  const step = digits === 0 ? "1" : `0.${"0".repeat(digits - 1)}1`;
  const priceOf = (kind: GearItemKind) => {
    const cents = counterRentalLineCents(shop.rentalPricing, kind, days);
    return cents === null ? "" : minorToMajor(cents, currency).toFixed(digits);
  };
  const payments = paymentChoices(t, canInvoice && Boolean(person.email));
  // Why an invoice is not on offer, said only to someone who could send one.
  const paymentNote =
    canInvoice && !person.email ? (
      t("counterRentals.new.pay.noEmail", { name: person.fullName })
    ) : canManageOrders && !paymentsReady ? (
      <ConnectPayments shopSlug={shopSlug} t={t} />
    ) : null;
  const byKind = GEAR_KIND_ORDER.map((kind) => ({
    kind,
    kindLabel: gearItemKindLabel(t, kind),
    units: units
      .filter((unit) => unit.kind === kind)
      .map((unit) => pickerUnit(unit, { t, cards, price: priceOf(unit.kind) }))
      .sort((a, b) => a.order - b.order),
  })).filter((group) => group.units.length > 0);
  const setPrice =
    shop.rentalPricing.setCents === null
      ? null
      : minorToMajor(shop.rentalPricing.setCents * days, currency).toFixed(digits);

  return (
    <form action={createCounterRentalAction} className="space-y-10">
      <input type="hidden" name="personId" value={person.id} />
      <input type="hidden" name="from" value={from} />
      <input type="hidden" name="until" value={until} />
      <KeepTypedOnRefusal form={COUNTER_RENTAL_FORM} scope={keptScope} restore={refusal !== null} />
      {fleetSize === 0 || byKind.length === 0 ? (
        <NothingToRent fleetSize={fleetSize} shopSlug={shopSlug} notice={notice} t={t} />
      ) : (
        <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={CART_WORDS}>
          <CounterRentalCart
            key={person.id}
            canUseNitrox={nitroxCard}
            groups={byKind}
            coreKinds={counterRentalCoreKinds(shop.rentalItems)}
            nitroxFillMethod={shop.nitroxFillMethod}
            setPrice={setPrice}
            days={days}
            fillOptions={tankFillOptions(t, t("counterRentals.new.fillChoose"))}
            currency={currency}
            locale={locale}
            step={step}
            payments={payments}
            paymentNote={paymentNote}
            invoiceExtras={
              shop.taxEnabled ? (
                <InvoiceAddressFields
                  t={t}
                  demoAddress={shop.isDemo ? shop : null}
                  className="rounded-lg border border-border p-4"
                />
              ) : null
            }
            notice={<FormStatus tone="danger">{notice}</FormStatus>}
            restoreKept={refusal ? keptScope : null}
            refusal={refusal}
          />
        </StaffIntlProvider>
      )}
    </form>
  );
}
