import type { Metadata } from "next";
import Link from "next/link";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import { requireShopSurface } from "@/features/accounts/session";
import {
  canPersonManageMessagingSettings,
  getDiverMessagesPage,
} from "@/features/messages/diver-messages-page";
import { requestLocale } from "@/i18n/request";
import { DIVER_LOCALES, isDiverLocale, toDiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { settingsPaneClass } from "../_components/settings-pane";

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Messages your divers get — DiveDay" };

// `instant = true` asserts that navigating into this page paints its
// `loading.tsx` at once (ADR 20260804-instant-navigation).
export const instant = true;

/**
 * **Messages your divers get** (notifications-15): each message a diver can
 * receive, as the email and as the text, in either language, rendered by the
 * real renderers from sample facts. Nothing is sent.
 */
export default async function DiverMessagesPage({
  params,
  searchParams,
}: {
  params: Promise<{ shopSlug: string }>;
  searchParams: Promise<{ lang?: string }>;
}) {
  const { shopSlug } = await params;
  const { lang } = await searchParams;
  const { shop } = await requireShopSurface(shopSlug, {
    allow: canPersonManageMessagingSettings,
    refusal: { notice: "settings-not-authorized" },
  });
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const shown = isDiverLocale(lang) ? lang : toDiverLocale(shop.defaultLocale);
  const { messages } = getDiverMessagesPage(shop, shown, {
    diverName: t("settings.diverMessages.sample.diverName"),
    tripTitle: t("settings.diverMessages.sample.tripTitle"),
    alternativeTitle: t("settings.diverMessages.sample.alternativeTitle"),
  });
  const here = shopPath(shopSlug, "settings", "diver-messages");

  return (
    <main className={settingsPaneClass()}>
      <ShopPageHeader
        eyebrow={t("settings.main.eyebrow")}
        title={t("settings.diverMessages.title")}
        description={t("settings.diverMessages.description")}
      />
      <nav aria-label={t("settings.diverMessages.language")} className="mb-6 flex gap-2">
        {DIVER_LOCALES.map((language) => (
          <Link
            key={language}
            href={`${here}?lang=${language}`}
            aria-current={language === shown ? "page" : undefined}
            className={buttonClass({
              variant: language === shown ? "primary" : "secondary",
              size: "sm",
            })}
          >
            {t(`settings.diverMessages.languages.${language}`)}
          </Link>
        ))}
      </nav>
      <div className="space-y-10">
        {messages.map((message) => (
          <SectionCard key={message.id} as="section" aria-labelledby={`message-${message.id}`}>
            <h2 id={`message-${message.id}`} className={SECTION_TITLE_CLASS}>
              {t(`settings.diverMessages.kind.${message.id}`)}
            </h2>
            <p className="mt-1 text-sm text-muted">
              {t("settings.diverMessages.subject", { subject: message.email.subject })}
            </p>
            <iframe
              title={message.email.subject}
              srcDoc={message.email.html}
              sandbox=""
              className="mt-4 h-[28rem] w-full rounded-lg border border-border bg-background"
            />
            {message.text ? (
              <div className="mt-4">
                <p className="text-sm font-medium">{t("settings.diverMessages.textHeading")}</p>
                <p className="mt-2 max-w-md whitespace-pre-wrap rounded-2xl bg-surface-sunken p-4 text-sm">
                  {message.text}
                </p>
              </div>
            ) : null}
          </SectionCard>
        ))}
      </div>
    </main>
  );
}
