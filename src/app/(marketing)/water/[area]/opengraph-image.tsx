import { ImageResponse } from "next/og";
import { CARD_STYLE, OG_CACHE, OG_COLORS, OG_WORDMARK, ogFooter } from "@/app/_og/card";
import { allowSvgRasterization } from "@/features/public-site/og-rasterizer";
import { waterArea } from "@/features/public-site/water-areas";
import { forecastHourFor, LIVE_WATER_READERS } from "@/features/public-site/water-today";
import { diverTranslator } from "@/i18n/messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { celsiusToFahrenheit } from "@/lib/sites/temperature-units";
import { nowDate } from "@/lib/time/clock";

const t = diverTranslator(DEFAULT_DIVER_LOCALE);

/**
 * The card an area page is shared with: the place, and this morning's wind and
 * water in American units, since the areas are all in Florida. With no
 * forecast it is the place alone.
 */
export const alt = t("linkCards.water.alt");

export const size = { width: 1200, height: 630 };

export const contentType = "image/png";

function windFact(wind: { direction: string | null; speedKnots: number }) {
  const speed = String(wind.speedKnots);
  return wind.direction
    ? t("linkCards.water.wind", { direction: wind.direction.toUpperCase(), speed })
    : t("linkCards.water.windCalm", { speed });
}

export default async function WaterAreaImage({ params }: { params: Promise<{ area: string }> }) {
  await allowSvgRasterization();
  const area = waterArea((await params).area);
  const now = nowDate();
  const forecast = area
    ? await LIVE_WATER_READERS.forecast(area, forecastHourFor(now, area.timeZone)).catch(() => null)
    : null;
  const facts = [
    forecast?.wind ? windFact(forecast.wind) : null,
    forecast?.surface
      ? t("linkCards.water.seas", {
          feet: String(Math.round(forecast.surface.waveHeightMeters * 3.28084)),
        })
      : null,
    forecast?.waterTemperatureC != null
      ? t("linkCards.water.water", {
          degrees: String(Math.round(celsiusToFahrenheit(forecast.waterTemperatureC))),
        })
      : null,
  ].filter((fact): fact is string => Boolean(fact));

  return new ImageResponse(
    <div style={CARD_STYLE}>
      {OG_WORDMARK}
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div style={{ display: "flex", fontSize: 30, color: OG_COLORS.muted }}>
          {t("waterToday.title")}
        </div>
        <div
          style={{
            display: "flex",
            fontSize: 72,
            fontWeight: 600,
            lineHeight: 1.05,
            letterSpacing: "-0.03em",
          }}
        >
          {area?.name ?? "DiveDay"}
        </div>
        {facts.length > 0 ? (
          <div style={{ display: "flex", fontSize: 40 }}>{facts.join("   ")}</div>
        ) : null}
      </div>
      {ogFooter(t("linkCards.water.footer"))}
    </div>,
    { ...size, headers: OG_CACHE.seats },
  );
}
