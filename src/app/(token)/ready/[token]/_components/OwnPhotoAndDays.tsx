import type { AppDb } from "@/db/client";
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { OwnPhoto } from "./OwnPhoto";
import { YourDays, type YourDaysSeat } from "./YourDays";

export function OwnPhotoAndDays({
  db,
  token,
  bookingId,
  data,
  delivered,
  locale,
  t,
}: {
  db: AppDb;
  token: string;
  bookingId: string;
  data: YourDaysSeat;
  delivered: boolean;
  locale: DiverLocale;
  t: DiverTranslator;
}) {
  return (
    <>
      <OwnPhoto
        db={db}
        token={token}
        delivered={delivered}
        identityHeld={data.identityHeld}
        locale={locale}
        timezone={data.detail.shop.timezone}
        t={t}
      />
      <YourDays ready={{ db, token, bookingId, data, delivered }} locale={locale} t={t} />
    </>
  );
}
