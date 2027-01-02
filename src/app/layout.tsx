import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { PreserveFormScroll } from "@/components/PreserveFormScroll";
// Deep import, not the `@/lib/messages/notifications` barrel: the barrel statically imports
// `./ses`, which imports `@aws-sdk/client-sesv2`.
import { publicAppUrl } from "@/lib/messages/notifications";
import { openGraphSite, sharedLinkCardImage } from "@/lib/public-site/site-metadata";
import { THEME_COLORS } from "./_brand/colors";
import { RootDocument } from "./_components/RootDocument";

export const metadata: Metadata = {
  // The canonical origin comes from APP_HOST (the same source bearer-token
  // links use); localhost keeps relative-URL resolution working in dev/e2e.
  metadataBase: new URL(publicAppUrl()),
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
 * **Safari reads a `<meta name="theme-color">` and not the manifest**, so `manifest.ts`'s
 * `theme_color` never reaches iOS without the document's own tag. Two media-qualified
 * values, because the tag is the one thing that colours the browser chrome above the page and the
 * page has two skins.
 */
export const viewport: Viewport = {
  themeColor: [...THEME_COLORS],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <RootDocument afterPage={<PreserveFormScroll />}>{children}</RootDocument>;
}
