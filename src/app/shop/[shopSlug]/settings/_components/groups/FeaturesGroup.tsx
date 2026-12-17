import { InsetGroup } from "@/components/ui/ledger";
import { SettingsDoorRow } from "../SettingsRows";
import { FEATURES_GROUP, SettingsGroup, type SettingsView } from "./kit";

/** The Features group: one door to the page of every on/off switch a shop owns. */
export function FeaturesGroup({ view }: { view: SettingsView }) {
  const { shopSlug, t } = view;
  return (
    <SettingsGroup group={FEATURES_GROUP} label={t(FEATURES_GROUP.labelKey)}>
      <InsetGroup>
        <SettingsDoorRow
          href={`/shop/${shopSlug}/settings/features`}
          heading={t("settings.main.features.door")}
        />
      </InsetGroup>
    </SettingsGroup>
  );
}
