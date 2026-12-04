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
// Deep import, not the `@/lib/messages/notifications` barrel: the barrel statically
// imports `./ses`, which imports `@aws-sdk/client-sesv2`. This is the *root*
// layout, so that edge put the SES SDK in the module graph of every page in
// the app to obtain a URL string. `app-url.ts` imports `@/lib/platform/configured` and
// one type, and nothing else.
import { publicAppUrl } from "@/lib/messages/notifications/app-url";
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
  // The app-wide floor, inherited only by pages that export no `openGraph`
  // block of their own — every page that does export one spreads
  // `openGraphSite` itself. See src/lib/public-site/site-metadata.ts.
  //
  // The card is named here rather than attached by file convention: it was
  // `src/app/opengraph-image.tsx` until issue #1709, and a metadata module in
  // this segment reaches the traced closure of every page entry in the app.
  // Naming it on the floor is what keeps `/sign-in` and every other page with
  // no words of its own unfurling with a picture, exactly as the file did. A
  // segment with its own `opengraph-image.tsx` still wins: Next only skips that
  // file when the *same* level's `openGraph` block names images.
  openGraph: { ...openGraphSite, images: [sharedLinkCardImage] },
  twitter: {
    card: "summary_large_image",
  },
  /**
   * **What an installed DiveDay looks like on iOS**, which is most of this
   * market. There was none of this until issue #794, so a crew member who added
   * DiveDay to their home screen got Safari's default chrome and no say in the
   * title under the icon.
   *
   * `statusBarStyle: "default"` rather than `black-translucent`: the latter
   * puts the page *under* the clock and battery, which needs the layout to
   * reserve that height, and a manifest read at the rail with the clock sitting
   * on top of the first diver's name is a worse trade than a plain bar.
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
      // Derived, never hard-coded — see `localeDirection`. Both shipped
      // locales read left to right, so this changes not one pixel today; what
      // it changes is that `globals.css`'s `:dir(rtl)` rule for the `<select>`
      // indicator can match at all, which it never could (issue #733).
      dir={localeDirection(DEFAULT_DIVER_LOCALE)}
      suppressHydrationWarning
      className={`${fontVariables} h-full antialiased`}
    >
      <head>
        {/* The build this document came from; the offline shell worker compares it with its asset list's. */}
        <meta name="diveday-build" content={process.env.NEXT_PUBLIC_DIVEDAY_BUILD_ID ?? "dev"} />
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
        {/*
         * Every page under `src/app` already renders its own top-level
         * `flex flex-1 flex-col` wrapper (or a `<main>` with the same
         * classes) as the direct child of `<body>` — this div reproduces
         * that same flex box one level up so the skip link has a stable,
         * focusable target without changing how any page's content sizes.
         */}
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
