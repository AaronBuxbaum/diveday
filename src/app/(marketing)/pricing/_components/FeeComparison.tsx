"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { ITEM_TITLE_CLASS } from "@/components/ui/typography";
import {
  COMPARED_SYSTEMS,
  type ComparedSystem,
  compareMonth,
  type DiveDayTerms,
  FEE_ASSUMPTIONS,
} from "@/features/money/fee-comparison";
import { mustExist } from "@/lib/platform/must-exist";
import { recordFrom } from "@/lib/platform/typed-record";
import { formatMoneyScanned } from "@/lib/time/format";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { MoneySlider } from "./MoneySlider";

const MAX_CENTS = 10_000_000;
const STEP_CENTS = 50_000;
const START_CENTS = 3_000_000;

/**
 * **The same month on two systems.** One slider for the money received and one table with a row per
 * fee and a column per system, every percent taken off the whole amount, and FareHarbor's OTA fee
 * on the 37% of it counted as through online travel agencies (footnoted, with its source).
 */
export function FeeComparison({
  fareHarborName,
  locale,
  diveDay,
}: {
  fareHarborName: string;
  locale: string;
  diveDay: DiveDayTerms;
}) {
  const t = useTranslations("marketing.pricing.compare");
  const [received, setReceived] = useState(START_CENTS);
  const { money, percent } = feeFormats(locale);
  return (
    <div className="mt-10">
      <div className="max-w-xl">
        <MoneySlider
          label={t("sliderLabel")}
          value={received}
          min={0}
          max={MAX_CENTS}
          step={STEP_CENTS}
          format={money}
          onChange={setReceived}
        />
      </div>

      <FeeTable
        received={received}
        diveDay={diveDay}
        locale={locale}
        names={{ fareharbor: fareHarborName, diveday: "DiveDay" }}
      />

      <p className="mt-3 text-xs leading-5 text-muted">
        *{" "}
        {t("otaFootnote", {
          share: percent(FEE_ASSUMPTIONS.otaShareBasisPoints / 10_000),
        })}{" "}
        <a
          href={FEE_ASSUMPTIONS.otaSourceUrl}
          target="_blank"
          rel="noopener"
          className="underline underline-offset-2"
        >
          {t("otaSource")}
        </a>
      </p>
    </div>
  );
}

function feeFormats(locale: string) {
  return {
    money: (cents: number) => formatMoneyScanned(cents, "usd", locale),
    percent: (fraction: number) =>
      cachedFormatter("num", Intl.NumberFormat, locale, {
        style: "percent",
        maximumFractionDigits: 1,
      }).format(fraction),
  };
}

type FeeLine = { label: string; cells: Record<ComparedSystem, string> };

function useFeeLines(
  byName: Record<ComparedSystem, ReturnType<typeof compareMonth>[number]>,
  diveDay: DiveDayTerms,
  locale: string,
): FeeLine[] {
  const t = useTranslations("marketing.pricing.compare");
  const { money, percent } = feeFormats(locale);
  const rate = (basisPoints: number) => percent(basisPoints / 10_000);
  // A fee's rate beside the dollars it comes to, "6% ($9,000)"; "Free" when it is nothing.
  const fee = (basisPoints: number, cents: number) =>
    basisPoints === 0 ? t("lines.free") : `${rate(basisPoints)} (${money(cents)})`;
  const card = (cents: number) =>
    `${rate(FEE_ASSUMPTIONS.cardBasisPoints)} + ${money(FEE_ASSUMPTIONS.cardFixedCents)} (${money(cents)})`;
  return [
    {
      label: t("lines.subscription"),
      cells: {
        fareharbor: t("lines.free"),
        diveday: diveDay.monthlyCents === 0 ? t("lines.free") : money(diveDay.monthlyCents),
      },
    },
    {
      label: t("lines.bookingFee"),
      cells: {
        fareharbor: fee(FEE_ASSUMPTIONS.fareHarborBasisPoints, byName.fareharbor.bookingFeeCents),
        diveday: fee(diveDay.basisPoints, byName.diveday.bookingFeeCents),
      },
    },
    {
      // Footnoted: the share of bookings that come through the agencies is an assumption.
      label: `${t("lines.otaFee")}*`,
      cells: {
        fareharbor: fee(FEE_ASSUMPTIONS.fareHarborOtaBasisPoints, byName.fareharbor.otaFeeCents),
        diveday: t("lines.free"),
      },
    },
    {
      label: t("lines.processing"),
      cells: {
        fareharbor: card(byName.fareharbor.processingCents),
        diveday: card(byName.diveday.processingCents),
      },
    },
  ];
}

function FeeTable({
  received,
  diveDay,
  locale,
  names,
}: {
  received: number;
  diveDay: DiveDayTerms;
  locale: string;
  names: Record<ComparedSystem, string>;
}) {
  const t = useTranslations("marketing.pricing.compare");
  const { money, percent } = feeFormats(locale);
  const rows = compareMonth(received, diveDay);
  const byName = recordFrom(COMPARED_SYSTEMS, (system) =>
    mustExist(
      rows.find((row) => row.system === system),
      `the ${system} row`,
    ),
  );
  const lines = useFeeLines(byName, diveDay, locale);
  return (
    <table className="mt-10 w-full table-fixed border-collapse text-start text-sm sm:text-base">
      <thead>
        <tr className="align-top">
          <td className="w-[28%] sm:w-[34%]" />
          {COMPARED_SYSTEMS.map((system) => (
            <th
              key={system}
              scope="col"
              className={`px-2 pt-4 pb-4 text-start font-normal sm:px-3 ${system === "diveday" ? "rounded-t-panel bg-surface" : ""}`}
            >
              <span className={ITEM_TITLE_CLASS}>{names[system]}</span>
              {system === "fareharbor" ? (
                <span className="block text-sm font-normal text-muted">
                  {t("systems.fareharbor.estimated")}
                </span>
              ) : null}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={line.label} className="border-t border-border">
            <th scope="row" className="py-3 pe-3 text-start font-normal text-muted">
              {line.label}
            </th>
            {COMPARED_SYSTEMS.map((system) => (
              <td
                key={system}
                className={`px-2 py-3 tabular-nums sm:px-3 ${system === "diveday" ? "bg-surface" : ""}`}
              >
                {line.cells[system]}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="border-t border-border-strong align-top">
          <th scope="row" className="py-4 pe-3 text-start font-normal text-muted">
            {t("lines.total")}
          </th>
          {COMPARED_SYSTEMS.map((system) => {
            const row = byName[system];
            return (
              <td
                key={system}
                className={`px-2 py-4 sm:px-3 ${system === "diveday" ? "rounded-b-panel bg-surface" : ""}`}
              >
                <span
                  // diveday:allow-type-ramp: smaller on a phone, where a third of the width holds "$1,941.90"
                  className="block text-lg font-semibold tracking-tight tabular-nums sm:text-3xl"
                  aria-live="polite"
                >
                  {money(row.totalCents)}
                </span>
                {received > 0 ? (
                  <span className="mt-1 block text-sm text-muted">
                    {t("totalNote", { percent: percent(row.totalCents / received) })}
                  </span>
                ) : null}
              </td>
            );
          })}
        </tr>
      </tfoot>
    </table>
  );
}
