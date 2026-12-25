import type { ShopYearSummary } from "@/features/reports/shop-year";
import {
  YEAR_CARD_SIZE,
  type YearCardPalette,
  yearCardBackground,
  yearCardPalette,
} from "@/features/reports/year-card";
import type { DiverTranslator } from "@/i18n/messages";
import { yearFacts, yearSentence } from "./year-card-words";

/**
 * **The shop's year as one 3:2 image** — the pass's
 * shape at card size, in the shop's colour, with the year's sentence, three facts and the strip of
 * days. Drawn by the staff act on the year page ("Print the card").
 */

export type YearCardYear = Pick<
  ShopYearSummary,
  "divers" | "boatsOut" | "siteCount" | "daysAtSea" | "boats" | "sites" | "busiestDay"
> & {
  strip: Pick<ShopYearSummary["strip"][number], "day" | "fill">[];
};

export function YearCard({
  year,
  shopName,
  range,
  brandColor,
  t,
  locale,
}: {
  year: YearCardYear;
  shopName: string;
  /** The year it covers (`yearRange`), or the month asked for. */
  range: string;
  /** The shop's `#rrggbb`, or null for DiveDay's own lagoon. */
  brandColor: string | null;
  t: DiverTranslator;
  locale: string;
}) {
  const palette = yearCardPalette(brandColor);
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 56,
        backgroundImage: yearCardBackground(palette),
        backgroundColor: palette.far,
        color: palette.ink,
        fontSize: 32,
      }}
    >
      <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
        <div
          style={{
            display: "flex",
            fontSize: 26,
            fontWeight: 700,
            letterSpacing: "0.12em",
            textTransform: "uppercase",
          }}
        >
          {shopName}
        </div>
        <div style={{ display: "flex", fontSize: 22, color: palette.muted }}>{range}</div>
      </div>

      <div
        style={{
          display: "flex",
          fontSize: 62,
          fontWeight: 700,
          lineHeight: 1.14,
          letterSpacing: "-0.02em",
          maxWidth: 1000,
        }}
      >
        {yearSentence(year, t)}
      </div>

      <div style={{ display: "flex", gap: 40 }}>
        {yearFacts(year, t, locale).map((fact) => (
          <div key={fact.key} style={{ display: "flex", flexDirection: "column", flex: 1, gap: 8 }}>
            <div style={{ display: "flex", fontSize: 44, fontWeight: 700 }}>{fact.value}</div>
            <div
              style={{
                display: "flex",
                fontSize: 18,
                fontWeight: 700,
                letterSpacing: "0.1em",
                textTransform: "uppercase",
                color: palette.muted,
              }}
            >
              {fact.label}
            </div>
          </div>
        ))}
      </div>

      <YearCardStrip year={year} palette={palette} />
    </div>
  );
}

/**
 * The strip at card size: the same fifty-odd columns of seven the year page draws, in the ink at
 * four strengths rather than in the lagoon.
 */
function YearCardStrip({ year, palette }: { year: YearCardYear; palette: YearCardPalette }) {
  const columns: YearCardYear["strip"][] = [];
  for (let index = 0; index < year.strip.length; index += 7) {
    columns.push(year.strip.slice(index, index + 7));
  }
  return (
    <div style={{ display: "flex", gap: 3 }}>
      {columns.map((week, column) => (
        <div
          key={week.find((cell) => cell.day)?.day ?? `week-${column}`}
          style={{ display: "flex", flexDirection: "column", gap: 3 }}
        >
          {week.map((cell, row) => (
            <div
              key={cell.day ?? `pad-${column}-${row}`}
              style={{
                display: "flex",
                width: 15,
                height: 15,
                borderRadius: 2,
                // A padding square before the year's first day draws nothing at
                // all; a day at sea draws its water.
                backgroundColor: cell.day === null ? "transparent" : palette.fills[cell.fill],
              }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export { YEAR_CARD_SIZE };
