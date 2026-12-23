import { GroupLabel } from "@/components/ui/group-label";
import { InsetGroup } from "@/components/ui/ledger";
import type { getShopStripeAccount, stripeCurrencyMismatch } from "@/db/money/stripe-accounts";
import { BASICS_GROUP_ID, SETTINGS_GROUPS, settingsGroupHref } from "../../settings-groups";
import { SettingsDoorRow } from "../SettingsRows";
import { contactRow } from "./contact-row";
import { BASICS_GROUP, SettingsGroup, type SettingsView } from "./kit";
import { timezoneRow, unitsRow } from "./shop-basics-rows";
import { stripeRow } from "./stripe-row";

/** **Basics**: what a shop sets in its first month, then a door to each other group. */
export function BasicsGroup({
  view,
  canPayments,
  canManageTeam,
  canManageWaivers,
  hasPricedRecords,
  currencyMismatch,
  boatsWithoutRadioIdentity,
  account,
  connectConfigured,
}: {
  view: SettingsView;
  canPayments: boolean;
  canManageTeam: boolean;
  canManageWaivers: boolean;
  hasPricedRecords: boolean;
  currencyMismatch: ReturnType<typeof stripeCurrencyMismatch>;
  /** Live boats with neither a call sign nor an MMSI (review B1), named on the fleet's door. */
  boatsWithoutRadioIdentity: number;
  account: Awaited<ReturnType<typeof getShopStripeAccount>>;
  connectConfigured: boolean;
}) {
  const { shop, shopSlug, t } = view;
  return (
    <SettingsGroup group={BASICS_GROUP} label={t(BASICS_GROUP.labelKey)}>
      <InsetGroup>
        {contactRow(view)}
        <SettingsDoorRow
          href={`/shop/${shopSlug}/settings/profile`}
          heading={t("settings.main.profile.heading")}
        />
        {timezoneRow(view)}
        {unitsRow(view, { canPayments, hasPricedRecords, currencyMismatch })}
        {canManageTeam ? (
          <SettingsDoorRow
            href={`/shop/${shopSlug}/settings/team`}
            heading={t("settings.main.team.heading")}
          />
        ) : null}
        {canManageWaivers ? (
          <SettingsDoorRow
            href={`/shop/${shopSlug}/settings/waivers`}
            heading={t("settings.main.waivers.heading")}
          />
        ) : null}
        {canPayments ? stripeRow(view, { account, connectConfigured }) : null}
        <SettingsDoorRow
          href={`/shop/${shopSlug}/settings/trip-defaults`}
          heading={t("settings.tripDefaults.heading")}
        />
        {shop.hasBoatDiving ? (
          <SettingsDoorRow
            href={`/shop/${shopSlug}/boats`}
            heading={t("boats.heading")}
            note={
              boatsWithoutRadioIdentity > 0
                ? t("boats.radioIdentityMissing", { count: boatsWithoutRadioIdentity })
                : undefined
            }
          />
        ) : null}
      </InsetGroup>
      <div data-settings-door className="mt-10">
        <GroupLabel as="h2" id="everything-else" className="mb-3 scroll-mt-24">
          {t("settings.main.everythingElse")}
        </GroupLabel>
        <InsetGroup>
          {SETTINGS_GROUPS.filter((group) => group.id !== BASICS_GROUP_ID).map((group) => (
            <SettingsDoorRow
              key={group.id}
              href={settingsGroupHref(`/shop/${shopSlug}`, group.id)}
              heading={t(group.labelKey)}
            />
          ))}
        </InsetGroup>
      </div>
    </SettingsGroup>
  );
}
