import { SubmitButton } from "@/components/SubmitButton";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { FactLine } from "@/components/ui/FactLine";
import { controlClass, Field, FieldActions, FieldGrid } from "@/components/ui/form";
import { resendContactConfirmationAction, saveContactAction } from "../../shop-actions";
import { SettingsRow } from "../SettingsRows";
import { SectionNotice, type SettingsView } from "./kit";

export function contactRow({ shop, t, banner, activeSection, notSet }: SettingsView) {
  const contactText = <FactLine facts={[shop.contactEmail, shop.contactPhone]} empty={notSet} />;
  // An address the shop has not yet confirmed is the one exceptional state on this row: until the
  // link sent there is opened, diver replies are not routed to it.
  const contactUnconfirmed = Boolean(shop.contactEmail && !shop.contactEmailConfirmedAt);
  const contactValue = contactUnconfirmed ? (
    <>
      {contactText} <Badge tone="warning">{t("settings.main.contact.awaitingConfirmation")}</Badge>
    </>
  ) : (
    contactText
  );
  return (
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
        <Field label={t("settings.main.contact.emailLabel")} hint={t("settings.main.optionalHint")}>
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
        <Field label={t("settings.main.contact.phoneLabel")} hint={t("settings.main.optionalHint")}>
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
  );
}
