import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { FactLine } from "@/components/ui/FactLine";
import { controlClass, DateField, Field, FieldActions, FieldGrid } from "@/components/ui/form";
import { InsetGroup } from "@/components/ui/ledger";
import type { ConnectionState } from "@/features/shop-setup/connections";
import { deskTimeOn, deskTimeValue } from "@/lib/messages/desk-hours";
import { nowDate } from "@/lib/time/clock";
import { formatTime } from "@/lib/time/format";
import { saveDeskHoursAction, saveReviewUrlAction } from "../../messages-actions";
import { resendContactConfirmationAction, saveContactAction } from "../../shop-actions";
import { SettingsDoorRow, SettingsRow } from "../SettingsRows";
import {
  CONNECTION_STATE_KEYS,
  MESSAGES_GROUP,
  SectionNotice,
  SettingsGroup,
  type SettingsView,
} from "./kit";

/**
 * **Messages**: how divers reach the shop and how the shop answers. The address
 * divers write to (and replies are routed to), the desk's hours, reviews, the
 * review link and the shop's own WhatsApp sender. A staffer's own Monday email
 * and after-hours ping are about the staffer, not the shop, so they live in the
 * My account menu (issue #2813).
 */
export function MessagesGroup({
  view,
  canManageMessaging,
  whatsappState,
}: {
  view: SettingsView;
  canManageMessaging: boolean;
  /** The sender's connection state, for the pill on its door (issue #3661). */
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
  const contactText = <FactLine facts={[shop.contactEmail, shop.contactPhone]} empty={notSet} />;
  // An address the shop has not yet confirmed is the one exceptional state on
  // this row: until the link sent there is opened, diver replies are not
  // routed to it (issue #1288). Confirmed is the quiet default and says nothing.
  const contactUnconfirmed = Boolean(shop.contactEmail && !shop.contactEmailConfirmedAt);
  const contactValue = contactUnconfirmed ? (
    <>
      {contactText} <Badge tone="warning">{t("settings.main.contact.awaitingConfirmation")}</Badge>
    </>
  ) : (
    contactText
  );
  return (
    <SettingsGroup group={MESSAGES_GROUP} label={t(MESSAGES_GROUP.labelKey)}>
      <InsetGroup>
        <SettingsRow
          heading={t("settings.main.contact.heading")}
          value={contactValue}
          description={t("settings.main.contact.description")}
          detail={t("settings.main.contact.detail")}
          sectionId="contact"
          activeSection={activeSection}
        >
          <SectionNotice banner={banner} section="contact" active={activeSection} />
          <FieldGrid as="form" action={saveContactAction} columns={2} className="mt-4">
            <Field
              label={t("settings.main.contact.emailLabel")}
              hint={t("settings.main.optionalHint")}
            >
              <input
                name="contactEmail"
                type="email"
                maxLength={200}
                autoComplete="email"
                defaultValue={shop.contactEmail ?? ""}
                placeholder="hello@yourshop.com"
                className={controlClass}
              />
            </Field>
            <Field
              label={t("settings.main.contact.phoneLabel")}
              hint={t("settings.main.optionalHint")}
            >
              <input
                name="contactPhone"
                type="tel"
                maxLength={40}
                autoComplete="tel"
                defaultValue={shop.contactPhone ?? ""}
                placeholder="+1 305 555 0134"
                className={controlClass}
              />
            </Field>
            <FieldActions>
              <SubmitButton
                pendingLabel={t("words.busy.saving")}
                className={buttonClass({ variant: "secondary" })}
              >
                {t("settings.main.contact.submit")}
              </SubmitButton>
            </FieldActions>
          </FieldGrid>
          {contactUnconfirmed ? (
            <form action={resendContactConfirmationAction} className="mt-3">
              <SubmitButton
                pendingLabel={t("words.busy.sending")}
                className={buttonClass({ variant: "ghost" })}
              >
                {t("settings.main.contact.resend")}
              </SubmitButton>
            </form>
          ) : null}
        </SettingsRow>

        {/* When somebody is at the desk. A diver message outside these hours
          pings the staff who asked, from their own email settings. */}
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

        {/* One of the few rows another surface links straight to: the Reviews
          page's empty state names this box, so it opens itself on the
          `#review-link` fragment rather than dropping a shop at a closed
          row. */}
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

        {/* Owner/manager only, like the payment rows: the credential it
          stores can send messages as the business. */}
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
