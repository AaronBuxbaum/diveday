import { ImageResponse } from "next/og";
import { CARD_STYLE, OG_CACHE, OG_COLORS, OG_WORDMARK, ogFooter } from "@/app/_og/card";
import { allowSvgRasterization } from "@/features/public-site/og-rasterizer";
import { waterArea } from "@/features/public-site/water-areas";
import { forecastHourFor, LIVE_WATER_READERS } from "@/features/public-site/water-today";
import { celsiusToFahrenheit } from "@/lib/sites/temperature-units";
import { nowDate } from "@/lib/time/clock";

// i18n-exempt-file: link-preview card rendered for crawlers with no visitor
// locale context, the same carve-out as the shop's own `opengraph-image.tsx`.
/**
 * The card an area page is shared with: the place, and this morning's wind and
 * water in American units, since the areas are all in Florida. With no
 * forecast it is the place alone.
 */
export const alt = "The water today on DiveDay: wind, seas, and water temperature for a dive area.";

export const size = { width: 1200, height: 630 };

export const contentType = "image/png";

export default async function WaterAreaImage({ params }: { params: Promise<{ area: string }> }) {
  await allowSvgRasterization();
  const area = waterArea((await params).area);
  const now = nowDate();
  const forecast = area
    ? await LIVE_WATER_READERS.forecast(area, forecastHourFor(now, area.timeZone)).catch(() => null)
    : null;
  const facts = [
    forecast?.wind
      ? `Wind ${forecast.wind.direction ? `${forecast.wind.direction.toUpperCase()} ` : ""}${forecast.wind.speedKnots} kt`
      : null,
    forecast?.surface ? `Seas ${Math.round(forecast.surface.waveHeightMeters * 3.28084)} ft` : null,
    forecast?.waterTemperatureC != null
      ? `Water ${Math.round(celsiusToFahrenheit(forecast.waterTemperatureC))}°F`
      : null,
  ].filter((fact): fact is string => Boolean(fact));

  return new ImageResponse(
    <div style={CARD_STYLE}>
      {OG_WORDMARK}
      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        <div style={{ display: "flex", fontSize: 30, color: OG_COLORS.muted }}>The water today</div>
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
      {ogFooter("Numbers, not a verdict")}
    </div>,
    { ...size, headers: OG_CACHE.seats },
  );
}
