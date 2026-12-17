import type { ReactNode } from "react";
import { ArrivalDeskFallback } from "@/components/MarketingArrivalDeskFallback";
import {
  BookingCardFallback,
  CoursePageFallback,
  GearRegisterFallback,
  OrdersLedgerFallback,
  ScheduleWeekFallback,
  SiteBriefingFallback,
  StorefrontFallback,
  WaiverSigningFallback,
} from "@/components/MarketingFeatureScreens";
import {
  FrontDeskReadinessFallback,
  NightBeforeBriefFallback,
  RecapPageFallback,
} from "@/components/MarketingScreenFallbacks";
import { CaptainPhoneFrame, MarketingMockup } from "@/components/MarketingSections";
import type { DiverLocale } from "@/i18n/settings";
import type { FeatureScreen as FeatureScreenCode } from "@/lib/public-site/feature-pages";

/** The drawing for each code a feature page names (`src/lib/public-site/feature-pages.ts`). */
const SCREENS: Record<
  Exclude<FeatureScreenCode, "rollCall">,
  (locale: DiverLocale) => ReactNode
> = {
  bookingCard: (locale) => <BookingCardFallback locale={locale} />,
  storefront: (locale) => <StorefrontFallback locale={locale} />,
  waiverSigning: (locale) => <WaiverSigningFallback locale={locale} />,
  readiness: (locale) => <FrontDeskReadinessFallback locale={locale} />,
  nightBefore: (locale) => <NightBeforeBriefFallback locale={locale} />,
  arrivalDesk: (locale) => <ArrivalDeskFallback locale={locale} />,
  siteBriefing: (locale) => <SiteBriefingFallback locale={locale} />,
  gearRegister: (locale) => <GearRegisterFallback locale={locale} />,
  scheduleWeek: (locale) => <ScheduleWeekFallback locale={locale} />,
  coursePage: (locale) => <CoursePageFallback locale={locale} />,
  ordersLedger: (locale) => <OrdersLedgerFallback locale={locale} />,
  recapPage: (locale) => <RecapPageFallback locale={locale} view="report" />,
  reviewAsk: (locale) => <RecapPageFallback locale={locale} view="review" state="posted" />,
};

export function FeatureScreen({
  screen,
  label,
  locale,
}: {
  screen: FeatureScreenCode;
  /** What the drawing shows, resolved by the caller: it is the panel's `aria-label`. */
  label: string;
  locale: DiverLocale;
}) {
  if (screen === "rollCall") {
    return <CaptainPhoneFrame label={label} locale={locale} />;
  }
  return <MarketingMockup label={label}>{SCREENS[screen](locale)}</MarketingMockup>;
}
