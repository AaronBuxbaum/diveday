import { InsetGroup } from "@/components/ui/ledger";
import { ShopNotice } from "@/components/ui/outcome";
import { SettingsDoorRow } from "../SettingsRows";
import { MONEY_GROUP, SettingsGroup, type SettingsView } from "./kit";
import { buddyCreditRow, passThroughRow } from "./money-rows";

/** The Money group: the bookkeeper's file, a pass-through fee, buddy credit and DiveDay's bill. */
export function MoneyGroup({
  view,
  canPayments,
  canViewBilling,
}: {
  view: SettingsView;
  canPayments: boolean;
  canViewBilling: boolean;
}) {
  const { shopSlug, t } = view;
  return (
    <SettingsGroup group={MONEY_GROUP} label={t(MONEY_GROUP.labelKey)}>
      <InsetGroup>
        <SettingsDoorRow
          href={`/shop/${shopSlug}/settings/bookkeeper`}
          heading={t("reports.bookkeeper.label")}
        />
        {canPayments ? (
          <>
            {passThroughRow(view)}
            {buddyCreditRow(view)}
          </>
        ) : null}

        {/* What DiveDay itself costs: the plan, a free term, the card on
          file. Its own page, owner only (ADR 20261007-subscription-billing).
          Purely informational: nothing locks when a payment lapses.
          It sat in an Account group beside a staffer's own password; it is the
          shop's subscription, so it lives with the shop's money. */}
        {canViewBilling ? (
          <SettingsDoorRow
            href={`/shop/${shopSlug}/settings/billing`}
            heading={t("billing.title")}
          />
        ) : null}
      </InsetGroup>

      {canPayments ? null : (
        <div className="mt-6">
          <ShopNotice tone="neutral" role="status">
            {t("settings.main.paymentsGate.notice")}
          </ShopNotice>
        </div>
      )}
    </SettingsGroup>
  );
}
