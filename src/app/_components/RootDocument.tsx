import type { ReactNode } from "react";
import { RootSkipLink } from "@/components/RootSkipLink";
import { deviceTextSizeScript } from "@/features/platform/device-text-size";
import { localeCorrectionScript, localeDirection } from "@/i18n/lang-script";
import { diverTranslator } from "@/i18n/messages";
import { DEFAULT_DIVER_LOCALE, DIVER_LOCALES } from "@/i18n/settings";
import { boatModeScript } from "@/lib/platform/boat-mode";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";
import { recordFrom } from "@/lib/platform/typed-record";
import { fontVariables } from "../_fonts/fonts";
import { Observability } from "../observability-client";
import "../globals.css";

const skipLinkLabels = recordFrom(DIVER_LOCALES, (locale) =>
  diverTranslator(locale)("nav.skipToContent"),
);

/** The one document: the root layout's, and the global not-found page's, which Next renders without a layout. */
export function RootDocument({
  children,
  afterPage,
}: {
  children: ReactNode;
  afterPage?: ReactNode;
}) {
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
        <script suppressHydrationWarning>{localeCorrectionScript()}</script>
        <script suppressHydrationWarning>{deviceTextSizeScript()}</script>
        <script suppressHydrationWarning>{boatModeScript()}</script>
      </head>
      <body className="min-h-full flex flex-col">
        <RootSkipLink labels={skipLinkLabels} />
        <div id="main-content" tabIndex={-1} className="flex flex-1 flex-col outline-none">
          {children}
        </div>
        {afterPage}
        <Observability />
      </body>
    </html>
  );
}
