import { TONE_PANEL_CLASS } from "@/components/ui/card";
import type { AppDb } from "@/db/client";
import { backOnOffer } from "@/db/trips/back-on-notices";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { BackOnHold } from "./BackOnHold";

const BACK_ON_WORDS = ["trips.backOn", "shared.sendHold.undo"] as const;

export async function BackOnOffer({
  db,
  shopId,
  tripId,
  locale,
  timeZone,
  t,
}: {
  db: AppDb;
  shopId: string;
  tripId: string;
  locale: string;
  timeZone: string;
  t: StaffTranslator;
}) {
  const offer = await backOnOffer(db, shopId, tripId);
  if (!offer) return null;
  return (
    <section
      data-back-on-offer=""
      className={`${TONE_PANEL_CLASS} space-y-3 border-border bg-surface`}
    >
      <div>
        {offer.toTell > 0 ? (
          <p className="text-pretty">{t("trips.backOn.untold", { count: offer.toTell })}</p>
        ) : null}
        {offer.refunded > 0 ? (
          <p className="text-sm text-pretty text-muted">
            {t("trips.backOn.refunded", { count: offer.refunded })}
          </p>
        ) : null}
        {offer.unconfirmed > 0 ? (
          <p className="text-sm text-pretty text-muted">
            {t("trips.backOn.unconfirmed", { count: offer.unconfirmed })}
          </p>
        ) : null}
      </div>
      {offer.toTell > 0 ? (
        <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={BACK_ON_WORDS}>
          <BackOnHold tripId={tripId} count={offer.toTell} />
        </StaffIntlProvider>
      ) : null}
    </section>
  );
}
