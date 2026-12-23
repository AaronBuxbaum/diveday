import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, DateField, Field, FieldActions, FieldGrid } from "@/components/ui/form";
import { InsetGroup } from "@/components/ui/ledger";
import type { ConnectionState } from "@/features/shop-setup/connections";
import { deskTimeOn, deskTimeValue } from "@/lib/messages/desk-hours";
import { nowDate } from "@/lib/time/clock";
import { formatTime } from "@/lib/time/format";
import { saveDeskHoursAction, saveReviewUrlAction } from "../../messages-actions";
import { SettingsDoorRow, SettingsRow } from "../SettingsRows";
import {
  CONNECTION_STATE_KEYS,
  MESSAGES_GROUP,
  SectionNotice,
  SettingsGroup,
  type SettingsView,
} from "./kit";

/** **Messages**: how divers reach the shop and how the shop answers. */
export function MessagesGroup({
  view,
  canManageMessaging,
  whatsappState,
}: {
  view: SettingsView;
  canManageMessaging: boolean;
  /** The sender's connection state, for the pill on its door. */
  whatsappState?: ConnectionState;
}) {
  const { shop, shopSlug, t, locale, banner, activeSection, notSet } = view;
  const reviewLinkValue = (() => {
    if (!shop.reviewUrl) return notSet;
    try {
      return new URL(shop.reviewUrl).hostname;
    } catch {
      return shop.reviewUrl;
    }
  })();
  const now = nowDate();
  const deskTime = (minute: number) =>
    formatTime(deskTimeOn(minute, now, shop.timezone), locale, shop.timezone);
  return (
    <SettingsGroup group={MESSAGES_GROUP} label={t(MESSAGES_GROUP.labelKey)}>
      <InsetGroup>
        <SettingsRow
          heading={t("settings.main.deskHours.heading")}
          value={t("settings.main.deskHours.value", {
            opens: deskTime(shop.deskOpensMinute),
            closes: deskTime(shop.deskClosesMinute),
          })}
          description={t("settings.main.deskHours.description")}
          sectionId="deskHours"
          activeSection={activeSection}
        >
          <SectionNotice banner={banner} section="deskHours" active={activeSection} />
          <FieldGrid as="form" action={saveDeskHoursAction} columns={2} className="mt-4">
            <Field label={t("settings.main.deskHours.opens")}>
              <DateField
                name="deskOpens"
                type="time"
                required
                defaultValue={deskTimeValue(shop.deskOpensMinute)}
              />
            </Field>
            <Field label={t("settings.main.deskHours.closes")}>
              <DateField
                name="deskCloses"
                type="time"
                required
                defaultValue={deskTimeValue(shop.deskClosesMinute)}
              />
            </Field>
            <FieldActions>
              <SubmitButton
                pendingLabel={t("words.busy.saving")}
                className={buttonClass({ variant: "secondary" })}
              >
                {t("settings.main.deskHours.submit")}
              </SubmitButton>
            </FieldActions>
          </FieldGrid>
        </SettingsRow>

        <SettingsRow
          heading={t("settings.main.reviewLink.heading")}
          value={reviewLinkValue}
          description={t("settings.main.reviewLink.description")}
          detail={t("settings.main.reviewLink.detail")}
          sectionId="reviewLink"
          activeSection={activeSection}
        >
          <SectionNotice banner={banner} section="reviewLink" active={activeSection} />
          <FieldGrid as="form" action={saveReviewUrlAction} columns={1} className="mt-4">
            <Field
              label={t("settings.main.reviewLink.label")}
              hint={t("settings.main.optionalHint")}
            >
              <input
                name="reviewUrl"
                type="url"
                maxLength={500}
                defaultValue={shop.reviewUrl ?? ""}
                placeholder="https://g.page/r/your-shop/review"
                className={controlClass}
              />
            </Field>
            <FieldActions>
              <SubmitButton
                pendingLabel={t("words.busy.saving")}
                className={buttonClass({ variant: "secondary" })}
              >
                {t("settings.main.reviewLink.submit")}
              </SubmitButton>
            </FieldActions>
          </FieldGrid>
        </SettingsRow>

        {canManageMessaging ? (
          <SettingsDoorRow
            href={`/shop/${shopSlug}/settings/whatsapp`}
            heading={t("settings.main.whatsapp.heading")}
            state={
              whatsappState
                ? {
                    text: t(CONNECTION_STATE_KEYS[whatsappState]),
                    tone: whatsappState === "needsAttention" ? "warning" : "neutral",
                  }
                : undefined
            }
          />
        ) : null}
      </InsetGroup>
    </SettingsGroup>
  );
}
