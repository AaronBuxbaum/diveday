import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldActions, FieldGrid } from "@/components/ui/form";
import { InsetGroup } from "@/components/ui/ledger";
import { Select } from "@/components/ui/Select";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { AddressSearch } from "../../AddressSearch";
import { saveJuniorBuddyPolicyAction } from "../../shop-actions";
import { SettingsDoorRow, SettingsRow } from "../SettingsRows";
import { SectionNotice, SettingsGroup, type SettingsView, SHOP_GROUP } from "./kit";
import { searchListingRow, seasonRow } from "./shop-rows";

/**
 * The Shop group: the teen buddy policy and where the shop is, then the season and the search
 * listing, and the doors to the shop's registers.
 */
export function ShopGroup({
  view,
  addressLookupEnabled,
}: {
  view: SettingsView;
  addressLookupEnabled: boolean;
}) {
  const { shop, shopSlug, t, locale, banner, activeSection, notSet } = view;
  // A row that states several facts does it through `FactLine`, so a line wraps only between facts.
  const addressValue =
    [shop.addressStreet, shop.addressLocality].filter(Boolean).join(", ") || notSet;
  return (
    <SettingsGroup group={SHOP_GROUP} label={t(SHOP_GROUP.labelKey)}>
      <InsetGroup>
        <SettingsRow
          heading={t("settings.main.juniorBuddy.heading")}
          value={t(
            shop.requireAdultBuddyForTeens
              ? "settings.main.juniorBuddy.required"
              : "settings.main.juniorBuddy.optional",
          )}
          detail={t("settings.main.juniorBuddy.detail")}
          sectionId="juniorBuddy"
          activeSection={activeSection}
        >
          <SectionNotice banner={banner} section="juniorBuddy" active={activeSection} />
          <FieldGrid as="form" action={saveJuniorBuddyPolicyAction} columns={1} className="mt-4">
            <Field label={t("settings.main.juniorBuddy.label")}>
              <Select
                name="juniorBuddy"
                defaultValue={shop.requireAdultBuddyForTeens ? "required" : "optional"}
                className={controlClass}
              >
                <option value="optional">{t("settings.main.juniorBuddy.optional")}</option>
                <option value="required">{t("settings.main.juniorBuddy.required")}</option>
              </Select>
            </Field>
            <FieldActions>
              <SubmitButton
                pendingLabel={t("words.busy.saving")}
                className={buttonClass({ variant: "secondary" })}
              >
                {t("settings.main.juniorBuddy.save")}
              </SubmitButton>
            </FieldActions>
          </FieldGrid>
        </SettingsRow>

        {/* One search box, no Save: picking a place *is* the save (ADR
          20260811-address-is-one-search-box). The five free-text boxes that
          used to sit under the lookup are gone — they were the source of
          every mangled address the lookup was introduced to prevent. */}
        <SettingsRow
          heading={t("settings.main.address.heading")}
          value={addressValue}
          detail={t("settings.main.address.detail")}
          sectionId="address"
          activeSection={activeSection}
        >
          <SectionNotice banner={banner} section="address" active={activeSection} />
          <StaffIntlProvider
            locale={locale}
            timeZone={shop.timezone}
            namespaces={[
              "settings.main.address",
              "settings.main.optionalHint",
              "words.busy.saving",
              "words.busy.removing",
            ]}
          >
            <AddressSearch
              initial={{
                addressStreet: shop.addressStreet ?? "",
                addressLocality: shop.addressLocality ?? "",
                addressRegion: shop.addressRegion ?? "",
                addressPostalCode: shop.addressPostalCode ?? "",
                addressCountry: shop.addressCountry ?? "",
              }}
              // No geocoder credentials is the ordinary local and self-hosted
              // case: the card says so in a sentence rather than offering a box
              // that answers nothing (src/lib/shop-setup/address-lookup.ts).
              enabled={addressLookupEnabled}
            />
          </StaffIntlProvider>
        </SettingsRow>

        {seasonRow(view)}

        {searchListingRow(view)}

        <SettingsDoorRow
          href={`/shop/${shopSlug}/settings/emergency-reference`}
          heading={t("settings.main.emergency.heading")}
        />

        <SettingsDoorRow href={`/shop/${shopSlug}/trip-tags`} heading={t("lenses.heading")} />

        <SettingsDoorRow
          href={`/shop/${shopSlug}/safety-checklist`}
          heading={t("settings.main.safetyChecklist.heading")}
        />
      </InsetGroup>
    </SettingsGroup>
  );
}
