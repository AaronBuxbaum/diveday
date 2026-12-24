import type { Metadata } from "next";
import Link from "next/link";
import { EntryShell } from "@/components/account/EntryShell";
import { MarketingFooter } from "@/components/MarketingFooter";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import { type DiverMessageKey, diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { MIGRATION_GUIDES } from "@/lib/public-site/migration-guides";
import { eventSource } from "@/lib/reports/funnel";
import { setupPreselection } from "@/lib/shop-setup/setup-requests";
import { DEFAULT_TIMEZONE } from "@/lib/time/timezones";
import { SetupRequestForm } from "./_components/SetupRequestForm";

// `instant = true`: the frame paints from the static shell while the locale and `?from=` stream in
// behind this segment's `loading.tsx` (ADR 20260804-instant-navigation).
export const instant = true;

const SETUP_NEXT_KEYS = [
  "marketing.setUp.next.reply",
  "marketing.setUp.next.asks",
  "marketing.setUp.next.ready",
  "marketing.setUp.next.free",
] as const satisfies readonly DiverMessageKey[];

export const metadata: Metadata = {
  title: "Get set up — DiveDay",
  description: "Tell us about your dive shop and we will set it up for you by hand.",
};

/**
 * **The "Get set up" door** (ADR 20261007-setup-request-form): every public set-up button lands
 * here, carrying its page's funnel tag in `?from=`, which the form posts back so the request reads
 * per surface. Shops are still opened by hand (ADR 20260925-shops-are-set-up-by-hand); this is how
 * a shop asks.
 */
export default async function GetSetUpPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>;
}) {
  const { from } = await searchParams;
  const locale = await requestLocale();
  const t = diverTranslator(locale);
  return (
    <div className="flex flex-1 flex-col">
      <EntryShell
        wordmark
        homeLink
        title={t("marketing.setUp.title")}
        description={
          // What happens after Send, before the first box: who replies and how soon, what they ask,
          // when the shop is usable, and that asking is free.
          <ul className="space-y-1">
            {SETUP_NEXT_KEYS.map((key) => (
              <li key={key}>{t(key)}</li>
            ))}
          </ul>
        }
        footer={
          <p>
            {t("account.onboard.alreadyHaveShop")}{" "}
            <Link href="/sign-in" className="font-medium text-primary hover:underline">
              {t("account.onboard.signIn")}
            </Link>
          </p>
        }
      >
        <DiverIntlProvider
          locale={locale}
          timeZone={DEFAULT_TIMEZONE}
          namespaces={["marketing.setUp", "common"]}
        >
          <SetupRequestForm
            source={eventSource(from)}
            systems={MIGRATION_GUIDES.map((guide) => ({
              slug: guide.slug,
              name: guide.competitor,
            }))}
            preselect={setupPreselection(from)}
          />
        </DiverIntlProvider>
      </EntryShell>
      <MarketingFooter />
    </div>
  );
}
