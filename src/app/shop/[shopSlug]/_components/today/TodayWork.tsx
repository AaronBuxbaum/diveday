import type { ShopSurface } from "@/features/accounts/session";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { DaySpine } from "./DaySpine";
import { QuietDay } from "./QuietDay";
import { recapEditorsFor } from "./recap-editors";
import { TodayFirstRun } from "./TodayFirstRun";
import type { TodayReading } from "./today-reading";
import { YourSessions } from "./YourSessions";

/** The day's work, or the quiet day that stands in its place when there is none. */
export async function TodayWork({
  reading: { home, moments, spine, spineDrafts, needsYou, evening, quietDay },
  session,
  db,
  shop,
  noted,
  shopSlug,
  now,
  locale,
  t,
}: {
  reading: TodayReading;
  session: ShopSurface["session"];
  db: ShopSurface["db"];
  shop: ShopSurface["shop"];
  /** A departure whose recap note was just saved; re-opens that station's editor. */
  noted: string | undefined;
  shopSlug: string;
  now: Date;
  locale: string;
  t: StaffTranslator;
}) {
  const { work } = home;
  if (quietDay) {
    return (
      <QuietDay
        shop={shop}
        nextDeparture={work.nextDeparture}
        loadOut={home.eveningClose.tomorrow}
        locale={locale}
        t={t}
      />
    );
  }
  const { closeout } = home;
  const recapEditors = await recapEditorsFor({ db, shop, closeout, noted, now, locale, t });
  return (
    <DaySpine
      context={{
        spine,
        highWind: work.highWind,
        shopSlug,
        mailShopName: shop.name,
        locale,
        timeZone: shop.timezone,
        currency: shop.currency,
        crewedTripIds: home.lens === "boat" ? work.crewedTripIds : undefined,
        readerPersonId: session.user.personId,
        drafts: spineDrafts,
        showPaymentsRow: moments.showPaymentsRow,
        firstBooking: moments.firstBooking,
        factOfScale: moments.factOfScale,
        crew: home.dayMoney.crew,
        evening: { ...evening, recapEditors },
        underHeader: !home.counterOpen,
        needsYou,
        now,
        sessions:
          home.lens === "sessions" ? (
            <YourSessions
              locale={locale}
              sessions={work.crewedSessions}
              shopSlug={shopSlug}
              timeZone={shop.timezone}
              now={now}
              canAskForCover={shop.crewScheduleEnabled}
            />
          ) : null,
        // **The spine's leading group, on the one morning it exists** (ADR
        // 20260827-first-light, decision 6).
        firstRun: home.firstRun ? (
          <TodayFirstRun
            {...{ shop, shopSlug, t }}
            firstRun={home.firstRun}
            // No APP_HOST (local dev, some tests): the path rather than a crash.
            scheduleUrl={moments.publicScheduleUrl}
            roles={session.user.roles}
          />
        ) : null,
      }}
    />
  );
}
