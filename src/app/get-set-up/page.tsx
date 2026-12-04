import type { Metadata } from "next";
import Link from "next/link";
import { EntryShell } from "@/components/account/EntryShell";
import { MarketingFooter } from "@/components/MarketingFooter";
import { type DiverMessageKey, diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { MIGRATION_GUIDES } from "@/lib/public-site/migration-guides";
import { eventSource } from "@/lib/reports/funnel";
import {
  SETUP_CURRENT_SYSTEM_KEYS,
  SETUP_CURRENT_SYSTEMS,
  setupPreselection,
} from "@/lib/shop-setup/setup-requests";
import { SetupRequestForm, type SetupRequestFormWords } from "./_components/SetupRequestForm";

// `instant = true`: the frame paints from the static shell while the locale
// and `?from=` stream in behind this segment's `loading.tsx` (ADR
// 20260804-instant-navigation).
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
 * **The "Get set up" door** (ADR 20261007-setup-request-form): every public
 * set-up button lands here, carrying its page's funnel tag in `?from=`, which
 * the form posts back so the request reads per surface. Shops are still opened
 * by hand (ADR 20260925-shops-are-set-up-by-hand); this is how a shop asks.
 * A switching guide's tag also answers "What do you use today?" and "Which
 * one?" with that guide's system (2026-10-22).
 *
 * The nav's own demo button is hidden, as on `/onboard`: Send is the page's
 * one primary. The demo waits on the thank-you page, for a reader with a reply
 * on the way.
 */
export default async function GetSetUpPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>;
}) {
  const { from } = await searchParams;
  const t = diverTranslator(await requestLocale());
  const words: SetupRequestFormWords = {
    shopName: t("marketing.setUp.shopName"),
    region: t("marketing.setUp.region"),
    runs: t("marketing.setUp.runs"),
    runsAnswers: {
      runsBoat: t("marketing.setUp.runsAnswers.boat"),
      runsShore: t("marketing.setUp.runsAnswers.shore"),
      runsPool: t("marketing.setUp.runsAnswers.pool"),
    },
    currentSystem: t("marketing.setUp.currentSystem"),
    notSpecified: t("marketing.setUp.notSpecified"),
    current: Object.fromEntries(
      SETUP_CURRENT_SYSTEMS.map((system) => [system, t(SETUP_CURRENT_SYSTEM_KEYS[system])]),
    ) as SetupRequestFormWords["current"],
    whichSystem: t("marketing.setUp.whichSystem"),
    anotherSystem: t("marketing.setUp.anotherSystem"),
    contactName: t("marketing.setUp.contactName"),
    email: t("marketing.setUp.email"),
    phone: t("marketing.setUp.phone"),
    optional: t("common.optional"),
    website: t("marketing.setUp.website"),
    submit: t("marketing.setUp.submit"),
    sending: t("words.busy.sending"),
    errors: {
      required: t("marketing.setUp.errors.required"),
      invalid: t("marketing.setUp.errors.invalid"),
      email: t("marketing.setUp.errors.email"),
    },
    rateLimited: t("common.rateLimited"),
  };

  return (
    <div className="flex flex-1 flex-col">
      <EntryShell
        wordmark
        homeLink
        title={t("marketing.setUp.title")}
        description={
          // What happens after Send, before the first box (issue #4319): who
          // replies and how soon (Aaron, 2026-11-16), what they ask, when the
          // shop is usable, and that asking is free.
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
        <SetupRequestForm
          source={eventSource(from)}
          words={words}
          systems={MIGRATION_GUIDES.map((guide) => ({ slug: guide.slug, name: guide.competitor }))}
          preselect={setupPreselection(from)}
        />
      </EntryShell>
      <MarketingFooter />
    </div>
  );
}
