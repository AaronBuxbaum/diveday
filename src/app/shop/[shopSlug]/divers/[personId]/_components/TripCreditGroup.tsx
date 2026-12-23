import { randomUUID } from "node:crypto";
import { getDb } from "@/db/client";
import { readTripCredit, tripCreditBookingOptions } from "@/features/money/trip-credit";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { ShopCurrency } from "@/lib/money/money";
import { formatDateTimeTz, formatMoneyCents } from "@/lib/time/format";
import { DiverFileGroupDisclosure } from "./DiverFileGroupDisclosure";
import { TripCreditForms } from "./TripCreditForms";
import { TripCreditHistory, tripCreditEntryKey } from "./TripCreditHistory";

const CREDIT_WORDS = ["divers.tripCredit", "words.busy.saving", "shared.forgiving"] as const;

export async function TripCreditGroup({
  shopId,
  personId,
  currency,
  timezone,
  locale,
  canGrant,
  removed,
  t,
}: {
  shopId: string;
  personId: string;
  currency: ShopCurrency;
  timezone: string;
  locale: string;
  canGrant: boolean;
  removed: boolean;
  t: StaffTranslator;
}) {
  const db = await getDb();
  const [credit, options] = await Promise.all([
    readTripCredit(db, shopId, personId, currency),
    removed ? Promise.resolve([]) : tripCreditBookingOptions(db, { shopId, personId }),
  ]);
  if (!canGrant && !credit.entries.length) return null;
  const balances = credit.balances.filter(
    (balance) => balance.balanceCents !== 0 || balance.currency === currency,
  );
  const summary = balances
    .map((balance) =>
      balance.balanceCents === null
        ? t("divers.tripCredit.unavailable")
        : formatMoneyCents(balance.balanceCents, balance.currency, locale),
    )
    .join(" · ");
  return (
    <DiverFileGroupDisclosure
      id="trip-credit"
      label={t("divers.tripCredit.title")}
      summary={summary}
    >
      {!removed && credit.balanceCents !== null ? (
        <StaffIntlProvider locale={locale} timeZone={timezone} namespaces={CREDIT_WORDS}>
          <TripCreditForms
            personId={personId}
            currency={currency}
            locale={locale}
            balanceCents={credit.balanceCents}
            canGrant={canGrant}
            grantAttemptId={randomUUID()}
            options={options.map((option) => ({
              ...option,
              attemptId: randomUUID(),
              date: formatDateTimeTz(option.startsAt, locale, timezone),
            }))}
          />
        </StaffIntlProvider>
      ) : null}
      <TripCreditHistory
        entries={credit.entries}
        locale={locale}
        timezone={timezone}
        title={t("divers.tripCredit.history")}
        kindLabel={(entry) => t(tripCreditEntryKey(entry))}
      />
    </DiverFileGroupDisclosure>
  );
}
