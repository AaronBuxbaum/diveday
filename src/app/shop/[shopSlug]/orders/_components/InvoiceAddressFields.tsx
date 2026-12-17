import { controlClass, Field, FieldGrid, legendClass } from "@/components/ui/form";
import { CUSTOMER_ADDRESS_FIELDS } from "@/features/money/payments";
import type { StaffTranslator } from "@/i18n/staff-messages";

/**
 * **Where the sale happened, for Stripe Tax** — the six billing fields every staff invoice form
 * asks for once a shop turns tax on.
 */
export function InvoiceAddressFields({
  t,
  demoAddress,
  className,
}: {
  t: StaffTranslator;
  demoAddress: {
    addressStreet: string | null;
    addressLocality: string | null;
    addressRegion: string | null;
    addressPostalCode: string | null;
    addressCountry: string | null;
  } | null;
  className: string;
}) {
  return (
    <fieldset className={className}>
      <legend className={`${legendClass} text-sm font-medium`}>
        {t("orders.new.taxLocationLegend")}
      </legend>
      <p className="mt-1 text-sm text-muted">{t("orders.new.taxLocationHint")}</p>
      <FieldGrid columns={2} className="mt-4">
        <Field label={t("orders.new.addressLine1")} className="sm:col-span-2">
          <input
            type="text"
            name={CUSTOMER_ADDRESS_FIELDS.line1}
            defaultValue={demoAddress?.addressStreet ?? ""}
            required
            autoComplete="billing address-line1"
            maxLength={200}
            className={controlClass}
          />
        </Field>
        <Field label={t("orders.new.addressLine2")} hint={t("orders.new.noteHint")}>
          <input
            type="text"
            name={CUSTOMER_ADDRESS_FIELDS.line2}
            autoComplete="billing address-line2"
            maxLength={200}
            className={controlClass}
          />
        </Field>
        <Field label={t("orders.new.city")}>
          <input
            type="text"
            name={CUSTOMER_ADDRESS_FIELDS.city}
            defaultValue={demoAddress?.addressLocality ?? ""}
            required
            autoComplete="billing address-level2"
            maxLength={100}
            className={controlClass}
          />
        </Field>
        <Field label={t("orders.new.region")} hint={t("orders.new.noteHint")}>
          <input
            type="text"
            name={CUSTOMER_ADDRESS_FIELDS.state}
            defaultValue={demoAddress?.addressRegion ?? ""}
            autoComplete="billing address-level1"
            maxLength={100}
            className={controlClass}
          />
        </Field>
        <Field label={t("orders.new.postalCode")}>
          <input
            type="text"
            name={CUSTOMER_ADDRESS_FIELDS.postalCode}
            defaultValue={demoAddress?.addressPostalCode ?? ""}
            required
            autoComplete="billing postal-code"
            maxLength={30}
            className={controlClass}
          />
        </Field>
        <Field label={t("orders.new.country")}>
          <input
            type="text"
            name={CUSTOMER_ADDRESS_FIELDS.country}
            defaultValue={demoAddress?.addressCountry ?? ""}
            required
            autoComplete="billing country"
            maxLength={2}
            pattern="[A-Za-z]{2}"
            placeholder={t("orders.new.countryPlaceholder")}
            className={`${controlClass} uppercase`}
          />
        </Field>
      </FieldGrid>
    </fieldset>
  );
}
