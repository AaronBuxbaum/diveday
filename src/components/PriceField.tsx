import { type ForgivingCopy, ForgivingInput } from "@/components/ui/ForgivingInput";
import { controlClass, Field } from "@/components/ui/form";
import { currencySymbol, minorToMajor } from "@/lib/money/money";

/**
 * A price box in the shop's currency, prefilled from stored minor units. An
 * empty box means unpriced — the one price-entry pattern every form uses, so a
 * shop never sees `type="number"` inputs in one place and free-text decimals
 * in another.
 *
 * Why, at length: `docs/engineering/code-notes/components-ui-form.md`, "PriceField".
 */
export function PriceField({
  id,
  name,
  label,
  hint,
  cents,
  currency,
  locale,
  copy,
  onCanonicalChange,
}: {
  id?: string;
  name: string;
  label: string;
  hint?: string;
  cents: number | null;
  currency: string;
  locale: string;
  /** Words for the reading line under the box (`forgivingCopy`). */
  copy: ForgivingCopy;
  onCanonicalChange?: (canonical: string) => void;
}) {
  return (
    <Field label={label} hint={hint}>
      <ForgivingInput
        className={controlClass}
        kind="money"
        id={id}
        name={name}
        locale={locale}
        currency={currency}
        copy={copy}
        defaultValue={cents === null ? "" : String(minorToMajor(cents, currency))}
        placeholder={currencySymbol(currency, locale)}
        onCanonicalChange={onCanonicalChange}
      />
    </Field>
  );
}
