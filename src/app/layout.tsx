import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { deviceTextSizeScript } from "@/features/platform/device-text-size";
import { boatModeScript } from "@/lib/platform/boat-mode";
import { THEME_COLORS } from "./_brand/colors";
import "./globals.css";
import { PreserveFormScroll } from "@/components/PreserveFormScroll";
import { SkipLink } from "@/components/SkipLink";
import { localeCorrectionScript, localeDirection } from "@/i18n/lang-script";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
// Deep import, not the `@/lib/messages/notifications` barrel: the barrel statically imports
// `./ses`, which imports `@aws-sdk/client-sesv2`.
import { publicAppUrl } from "@/lib/messages/notifications";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";
import { openGraphSite, sharedLinkCardImage } from "@/lib/public-site/site-metadata";
import { fontVariables } from "./_fonts/fonts";
import { Observability } from "./observability-client";

export const metadata: Metadata = {
  // The canonical origin comes from APP_HOST (the same source bearer-token
  // links use); localhost keeps relative-URL resolution working in dev/e2e.
  metadataBase: new URL(publicAppUrl() ?? "http://localhost:3000"),
  title: "DiveDay — a calmer way to run a dive day",
  description:
    "Bookings, waivers, cert checks, trip prep, and boat manifests in one calm place for the dive shop.",
  // The app-wide floor, inherited only by pages that export no `openGraph` block of their own —
  // every page that does export one spreads `openGraphSite` itself.
  openGraph: { ...openGraphSite, images: [sharedLinkCardImage] },
  twitter: {
    card: "summary_large_image",
  },
  /**
   * **What an installed DiveDay looks like on iOS**, which is most of this market: without it a
   * crew member who adds DiveDay to their home screen gets Safari's default chrome and no say in
   * the title under the icon.
   */
  appleWebApp: {
    capable: true,
    title: "DiveDay",
    statusBarStyle: "default",
  },
};

/**
 * **Safari reads a `<meta name="theme-color">` and not the manifest**, so
 * `manifest.ts`'s `theme_color` never reached iOS at all — the document carried
 * no such tag. Two media-qualified values, because the tag is the one thing
 * that colours the browser chrome above the page and the page has two skins.
 *
 * The two values, and why they are `--surface` rather than `--primary`, are in
 * `./_brand/colors`.
 */
export const viewport: Viewport = {
  themeColor: [...THEME_COLORS],
};

/**
 * The skip link's label needs the negotiated locale (`requestLocale`, backed
 * by `headers()`), same as every other diver-facing surface. Isolated in its
 * own component and wrapped in `<Suspense>` below so only this small piece
 * streams in at request time — the rest of the shell (including `<html>`,
 * fixed by the inline script instead; see lang-script.ts) stays static.
 */
async function LocalizedSkipLink() {
  const locale = await requestLocale();
  const t = diverTranslator(locale);
  return <SkipLink href="#main-content" label={t("nav.skipToContent")} level="root" />;
}

const defaultSkipLinkLabel = diverTranslator(DEFAULT_DIVER_LOCALE)("nav.skipToContent");

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang={DEFAULT_DIVER_LOCALE}
      // Derived, never hard-coded — see `localeDirection`.
      dir={localeDirection(DEFAULT_DIVER_LOCALE)}
      suppressHydrationWarning
      className={`${fontVariables} h-full antialiased`}
    >
      <head>
        <meta
          name="diveday-build"
          content={inlinedEnvironment.NEXT_PUBLIC_DIVEDAY_BUILD_ID ?? "dev"}
        />
        <script
          suppressHydrationWarning
          // biome-ignore lint/security/noDangerouslySetInnerHtml: static, locally-generated script (no user input) that corrects `lang` before first paint — see lang-script.ts
          dangerouslySetInnerHTML={{ __html: localeCorrectionScript() }}
        />
        <script
          suppressHydrationWarning
          // biome-ignore lint/security/noDangerouslySetInnerHtml: static device-size probe, before first paint (ADR 20260907-in-your-hands, 19d)
          dangerouslySetInnerHTML={{ __html: deviceTextSizeScript() }}
        />
        <script
          suppressHydrationWarning
          // biome-ignore lint/security/noDangerouslySetInnerHtml: static, locally-generated script (no user input) that applies a stored Boat mode before first paint — see boat-mode.ts
          dangerouslySetInnerHTML={{ __html: boatModeScript() }}
        />
      </head>
      <body className="min-h-full flex flex-col">
        <Suspense
          fallback={<SkipLink href="#main-content" label={defaultSkipLinkLabel} level="root" />}
        >
          <LocalizedSkipLink />
        </Suspense>
        <div id="main-content" tabIndex={-1} className="flex flex-1 flex-col outline-none">
          {children}
        </div>
        {/*
         * Mounted once, here, so every route gets the same-page form-submit
         * scroll preservation for free — see PreserveFormScroll.tsx. It owns
         * its own `<Suspense>` boundary (it reads URL data), so it costs the
         * root layout's static shell nothing.
         */}
        <PreserveFormScroll />
        <Observability />
      </body>
    </html>
  );
}
