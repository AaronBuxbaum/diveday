import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { EntryShell } from "@/components/account/EntryShell";
import { MarketingFooter } from "@/components/MarketingFooter";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { FieldErrorFocus } from "@/components/ui/FieldErrorFocus";
import { FormStatus } from "@/components/ui/form";
import { planCopyParams } from "@/features/money/billing";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { parseFirstDayFields } from "@/features/shop-setup/first-day";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { setUpHref } from "@/lib/reports/funnel";
import { OnboardDemoDoor } from "./_components/OnboardDemoDoor";
import { type FieldErrorOf, OwnerSection, ShopSection } from "./_components/OnboardSections";
import { SetupLinkField, setupLinkDoor } from "./_components/setup-link-door";
import { onboardAction } from "./actions";
import { onboardErrorField, onboardErrorMessage } from "./onboard-errors";

// `instant = true`: this route has a real static shell. See ADR 20260804-instant-navigation.
export const instant = true;

/**
 * Not a page anyone is sent to any more: every shop is set up by hand (ADR
 * 20260925-shops-are-set-up-by-hand), so it is out of the sitemap and out of the index. Without a
 * setup link it says where to ask; with a link that is still open, it is the form, filled in by the
 * founder or by the shop the link was forwarded to (ADR 20261009-single-use-setup-links).
 */
export const metadata: Metadata = {
  title: "Get set up — DiveDay",
  description: "Every DiveDay shop is set up by hand. Write to us to get yours.",
  robots: { index: false, follow: true },
  // The setup link's token rides this page's URL, and the default policy sends the full URL as the
  // referrer on every same-origin navigation away from it — where analytics would read it off
  // `document.referrer`.
  referrer: "no-referrer",
};

export default async function OnboardPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    shopName?: string;
    shopSlug?: string;
    timezone?: string;
    ownerName?: string;
    ownerEmail?: string;
    boat?: string;
    departure?: string;
    /** The setup link's token; without an open one there is no form (`setupLinkDoor`). */
    setup?: string | string[];
  }>;
}) {
  const { error, shopName, shopSlug, timezone, ownerName, ownerEmail, boat, departure, setup } =
    await searchParams;
  const [locale, offer] = await Promise.all([requestLocale(), requestPricingOffer()]);
  const t = diverTranslator(locale);

  // **Shut without an open link** (ADR 20261009-single-use-setup-links).
  const opened = await setupLinkDoor(setup);
  if (opened.door !== "open") redirect(setUpHref("onboard-closed"));

  const shopNameValue = shopName ?? opened.link.shopName;

  // The refusal lands on the box that earned it, not in a banner above the
  // whole form (docs/design/forms-and-controls.md); only a code about the
  // submission as a whole falls back to the action row.
  const errorText = error ? onboardErrorMessage(t, error, { shopSlug }) : undefined;
  const errorField = error ? onboardErrorField(error) : undefined;
  const fieldError: FieldErrorOf = (field) => (errorField === field ? errorText : undefined);
  return (
    <div className="flex flex-1 flex-col">
      <EntryShell
        wordmark
        homeLink
        width="lg"
        eyebrow={t("account.onboard.eyebrow")}
        title={t("account.onboard.title")}
        footer={
          <>
            <OnboardDemoDoor t={t} />
            <p>
              {t("account.onboard.alreadyHaveShop")}{" "}
              <Link href="/sign-in" className="font-medium text-primary hover:underline">
                {t("account.onboard.signIn")}
              </Link>
            </p>
          </>
        }
      >
        {errorField && errorField !== "form" ? <FieldErrorFocus key={error} /> : null}
        <form action={onboardAction} className="flex flex-col gap-5">
          <SetupLinkField token={opened.token} />
          <ShopSection
            t={t}
            fieldError={fieldError}
            shopName={shopNameValue}
            shopSlug={shopSlug}
            timezone={timezone}
            // A hand-edited parameter loses itself and nothing else.
            firstDay={parseFirstDayFields({ boat, departure })}
          />
          <OwnerSection
            t={t}
            fieldError={fieldError}
            ownerName={ownerName ?? opened.link.contactName}
            ownerEmail={ownerEmail ?? opened.link.email}
          />

          <SubmitButton
            pendingLabel={t("account.onboard.settingUp")}
            className={buttonClass({ className: "mt-2" })}
          >
            {t("account.onboard.submit")}
          </SubmitButton>
          {/* **One sentence, not four** (ADR 20260827-first-light, decision 1).
              A person about to sign up needs one fact: what it costs. Its
              figures come from the configured offer (ADR
              20261124-free-shops-no-trial), so a changed price changes this
              line with it; the other claims keep their paragraphs on the
              marketing pages the visitor came from. */}
          <p className="mx-auto max-w-prose text-center text-sm text-muted">
            {t("account.onboard.priceNote", planCopyParams(offer, locale))}
          </p>
          {errorField === "form" ? (
            <FormStatus tone="danger" className="justify-center">
              {errorText}
            </FormStatus>
          ) : null}
        </form>
      </EntryShell>
      <MarketingFooter />
    </div>
  );
}
