/** Read-only billing performance by current plan: pnpm billing:pricing-report. */
import { getDb } from "@/db/client";
import { pricingByPlan } from "@/features/money/pricing-report";
import { minorToMajorText } from "@/lib/money/money";

/** Each currency on its own, never summed: "USD 297.00, JPY 3000". */
const amounts = (rows: ReadonlyArray<{ currency: string | null; cents: number }>) =>
  rows.length === 0
    ? "-"
    : rows
        .map(({ currency, cents }) =>
          currency
            ? `${currency.toUpperCase()} ${minorToMajorText(cents, currency)}`
            : `${cents} (currency unknown)`,
        )
        .join(", ");

async function main(): Promise<number> {
  const rows = await pricingByPlan(await getDb());
  console.table(
    rows.map((row) => ({
      plan: row.plan,
      "set-up requests": row.setupRequests,
      shops: row.shops,
      "cards added": row.cardsAdded,
      "first paid": row.firstPaid,
      "active now": row.activeNow,
      canceled: row.canceled,
      revenue: amounts(row.revenue),
      "per paying shop": amounts(
        row.revenue.map((money) => ({
          currency: money.currency,
          cents: Math.round(money.cents / money.payingShops),
        })),
      ),
      "recorded collections": amounts(row.volume),
    })),
  );
  return 0;
}

void main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
