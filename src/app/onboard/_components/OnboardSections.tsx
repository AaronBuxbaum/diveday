import { DetectTimezone } from "@/components/DetectTimezone";
import { SuggestShopLink } from "@/components/SuggestShopLink";
import { TimezoneOptions } from "@/components/TimezoneOptions";
import { controlClass, DateField, Field, FieldGrid } from "@/components/ui/form";
import { GroupLabel } from "@/components/ui/group-label";
import { Select } from "@/components/ui/Select";
import { MAX_FIRST_DAY_NAME, type parseFirstDayFields } from "@/features/shop-setup/first-day";
import type { DiverTranslator } from "@/i18n/messages";
import { timezonePickerLabels } from "@/i18n/timezone-picker-labels";
import { APP_ORIGIN, publicAppUrl } from "@/lib/messages/notifications";
import { suggestShopSlug } from "@/lib/shop-setup/onboarding";
import { DEFAULT_TIMEZONE } from "@/lib/time/timezones";
import type { onboardErrorField } from "../onboard-errors";

/** The refusal's words for the box that earned it, and nothing for the rest. */
export type FieldErrorOf = (field: ReturnType<typeof onboardErrorField>) => string | undefined;

export function ShopSection({
  t,
  fieldError,
  shopName,
  shopSlug = suggestShopSlug(shopName),
  timezone,
  firstDay,
}: {
  t: DiverTranslator;
  fieldError: FieldErrorOf;
  shopName: string;
  shopSlug: string | undefined;
  timezone: string | undefined;
  firstDay: ReturnType<typeof parseFirstDayFields>;
}) {
  // The storefront address the shop link produces, minus the scheme: the owner
  // is reading an address, not following a link, and `https://` in front of it
  // is four characters of noise in a line whose whole job is the last word.
  // Never a literal — a fork, a staging deploy and the e2e fleet each run on
  // their own `APP_HOST`, and a hard-coded `dive.day` would tell all three the
  // wrong thing (ADR 20260827-first-light, decision 1).
  const storefrontHost = new URL(publicAppUrl() ?? APP_ORIGIN).host;
  return (
    <section className="flex flex-col gap-4">
      <GroupLabel as="h2">{t("account.onboard.shopSectionTitle")}</GroupLabel>
      <FieldGrid columns={2}>
        <Field label={t("account.onboard.shopNameLabel")} error={fieldError("shopName")}>
          <input
            id="shop-name"
            name="shopName"
            type="text"
            required
            autoComplete="organization"
            defaultValue={shopName}
            placeholder={t("account.onboard.shopNamePlaceholder")}
            className={controlClass}
          />
        </Field>
        <Field
          label={t("account.onboard.shopLinkLabel")}
          // `description`, not `hint`.
          description={
            <SuggestShopLink
              nameId="shop-name"
              slugId="shop-slug"
              initialSlug={shopSlug}
              urlLead={t("account.onboard.shopLinkUrlHint")}
              urlHost={storefrontHost}
              fieldError={fieldError("shopSlug")}
            />
          }
          error={fieldError("shopSlug")}
        >
          <input
            id="shop-slug"
            name="shopSlug"
            type="text"
            required
            defaultValue={shopSlug}
            placeholder={t("account.onboard.shopLinkPlaceholder")}
            pattern="^[a-z0-9-]+$"
            title={t("account.onboard.shopLinkTitle")}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
      <FieldGrid columns={1}>
        <Field label={t("account.onboard.timezoneLabel")} error={fieldError("timezone")}>
          {/* `required` is load-bearing twice over: the browser gate,
                and `Field`'s required asterisk, which it reads off this
                child's own props. */}
          <Select
            id="shop-timezone"
            name="timezone"
            required
            defaultValue={timezone || DEFAULT_TIMEZONE}
            className={controlClass}
          >
            <TimezoneOptions selected={timezone || DEFAULT_TIMEZONE} {...timezonePickerLabels(t)} />
          </Select>
        </Field>
        {/* Outside the Field, and rendering nothing: Field wires the
              label and the required marker by cloning a *single* native
              control child, so a sibling in that slot would silently
              cost this picker both. Preselects the device's own zone
              when the shop hasn't chosen one — a bounce back to this
              form carries `?timezone=`, and that answer always wins.
              `untouchedValue` is the same expression the `<Select>`
              above uses for its `defaultValue`, so a shop that reaches
              the picker before this page hydrates keeps its pick. */}
        <DetectTimezone
          selectId="shop-timezone"
          detect={!timezone}
          untouchedValue={timezone || DEFAULT_TIMEZONE}
        />
      </FieldGrid>
      <FieldGrid columns={2}>
        <Field label={t("account.onboard.boatLabel")} hint={t("common.optional")}>
          <input
            name="boat"
            type="text"
            defaultValue={firstDay.boatName ?? ""}
            placeholder={t("account.onboard.boatPlaceholder")}
            maxLength={MAX_FIRST_DAY_NAME}
            className={controlClass}
          />
        </Field>
        <Field label={t("account.onboard.firstDepartureLabel")} hint={t("common.optional")}>
          <DateField name="departure" type="time" defaultValue={firstDay.departure ?? ""} />
        </Field>
      </FieldGrid>
    </section>
  );
}

export function OwnerSection({
  t,
  fieldError,
  ownerName,
  ownerEmail,
}: {
  t: DiverTranslator;
  fieldError: FieldErrorOf;
  ownerName: string;
  ownerEmail: string;
}) {
  return (
    <section className="mt-2 flex flex-col gap-4">
      <GroupLabel as="h2">{t("account.onboard.youSectionTitle")}</GroupLabel>
      <FieldGrid columns={1}>
        <Field label={t("account.onboard.fullNameLabel")} error={fieldError("ownerName")}>
          <input
            name="ownerName"
            type="text"
            required
            autoComplete="name"
            defaultValue={ownerName}
            placeholder={t("account.onboard.fullNamePlaceholder")}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
      <FieldGrid columns={2}>
        <Field label={t("account.common.email")} error={fieldError("ownerEmail")}>
          <input
            name="ownerEmail"
            type="email"
            required
            autoComplete="email"
            defaultValue={ownerEmail}
            placeholder={t("account.onboard.emailPlaceholder")}
            className={controlClass}
          />
        </Field>
        <Field label={t("account.common.password")} error={fieldError("ownerPassword")}>
          <input
            name="ownerPassword"
            type="password"
            required
            autoComplete="new-password"
            placeholder={t("account.onboard.passwordPlaceholder")}
            minLength={8}
            maxLength={72}
            className={controlClass}
          />
        </Field>
      </FieldGrid>
    </section>
  );
}
