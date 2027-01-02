import { liveEnvironment } from "@/lib/platform/env";
import { externalHttpBlocked, type Fetch } from "@/lib/platform/seam";
import { AsyncTtlCache } from "@/lib/platform/ttl-lru";
import { isRecord } from "@/lib/platform/unknown-value";
import { nowDate, nowMs } from "@/lib/time/clock";
/** Open-Meteo supplies sea-surface temperature only ten days ahead. */
export const AUTOMATED_FORECAST_WINDOW_DAYS = 10;

const MILLISECONDS_PER_DAY = 86_400_000;

type ForecastPoint = { latitude: number; longitude: number };

/** The eight-point compass as codes: Spanish writes O for west, so "W" is a word, not a symbol. */
export const CARDINAL_DIRECTIONS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
export type CardinalDirection = (typeof CARDINAL_DIRECTIONS)[number];

/** The sea surface in the model's units, codes and numbers only; `shops.depth_unit` decides display. */
export type AutomatedSurfaceConditions = {
  /** Significant wave height (mean of the highest third): "2 ft seas", an average, not a ceiling. */
  waveHeightMeters: number;
  waveDirection: CardinalDirection | null;
  wavePeriodSeconds: number | null;
};

export type AutomatedWind = {
  speedKnots: number;
  gustsKnots: number | null;
  direction: CardinalDirection | null;
};

type AutomatedCurrent = {
  velocityKnots: number;
  direction: CardinalDirection | null;
};

type AutomatedSun = {
  sunrise: Date | null;
  sunset: Date | null;
};

/** How the sea reads to a diver, as a code, calmest to roughest (the period adjustment steps along it). */
export const SEA_STATES = [
  "glassy",
  "calm",
  "light_chop",
  "choppy",
  "rough",
  "very_rough",
] as const;
export type SeaState = (typeof SEA_STATES)[number];

export const WIND_STATES = [
  "calm_wind",
  "light_breeze",
  "breezy",
  "windy",
  "gale_warning",
] as const;
export type WindState = (typeof WIND_STATES)[number];

/**
 * Turns wind speed (knots) into a diver-facing reading.
 * Informs recreational divers of ride and surface comfort.
 */
export function windReading(wind: AutomatedWind | null): WindState | null {
  if (!wind) return null;
  if (wind.speedKnots < 7) return "calm_wind";
  if (wind.speedKnots < 15) return "light_breeze";
  if (wind.speedKnots < 22) return "breezy";
  if (wind.speedKnots < 28) return "windy";
  return "gale_warning";
}

/** Threshold in knots for high-wind advisories in Today queue. */
const HIGH_WIND_THRESHOLD_KNOTS = 22;

export function isHighWind(wind: AutomatedWind | null): boolean {
  if (!wind) return false;
  return (
    wind.speedKnots >= HIGH_WIND_THRESHOLD_KNOTS ||
    (wind.gustsKnots !== null && wind.gustsKnots >= 26)
  );
}

/**
 * Significant wave height (m) where each band after `glassy` starts. DiveDay's
 * own unreviewed estimates, finer than the Douglas/WMO scales where a dive day
 * is decided; to be checked in the pilot first call (section C2 of
 * `docs/product/pilot-kit/first-call-script.md`). Never a boarding gate:
 * readiness and admission never read it.
 */
const SEA_STATE_THRESHOLDS_M: readonly number[] = [0.2, 0.5, 0.9, 1.5, 2.5];

/**
 * Short-period wind chop reads a band rougher, long-period swell a band calmer.
 * The direction is sound; the pivots and size are unreviewed estimates. Gates nothing.
 */
const SHORT_PERIOD_SECONDS = 5;
const LONG_PERIOD_SECONDS = 9;

/** The plain reading of a sea forecast, or `null`; long-period softening stops at `calm`, never `glassy`. */
export function seaStateReading(surface: AutomatedSurfaceConditions | null): SeaState | null {
  if (!surface) return null;
  const band = SEA_STATE_THRESHOLDS_M.filter(
    (threshold) => surface.waveHeightMeters >= threshold,
  ).length;
  const period = surface.wavePeriodSeconds;
  const adjusted =
    period === null
      ? band
      : period <= SHORT_PERIOD_SECONDS
        ? band + 1
        : period >= LONG_PERIOD_SECONDS
          ? Math.max(1, band - 1)
          : band;
  return SEA_STATES[Math.min(adjusted, SEA_STATES.length - 1)] ?? "calm";
}

export type AutomatedMarineForecast = {
  waterTemperatureC: number | null;
  surface: AutomatedSurfaceConditions | null;
  wind: AutomatedWind | null;
  current: AutomatedCurrent | null;
  sun: AutomatedSun | null;
  source: "Open-Meteo marine forecast";
  validAt: Date;
};

const AUTOMATED_FORECAST_CACHE_TTL_MS = 5 * 60 * 1_000;
const AUTOMATED_FORECAST_CACHE_MAX_ENTRIES = 256;

/** Both providers' answers for one site, parsed; either may be missing. */
type ProviderPayloads = { marine: MarineResponse | null; weather: WeatherResponse | null };
const payloadCaches = new WeakMap<Fetch, AsyncTtlCache<string, ProviderPayloads | null>>();

function payloadCacheFor(fetcher: Fetch) {
  const existing = payloadCaches.get(fetcher);
  if (existing) return existing;
  const created = new AsyncTtlCache<string, ProviderPayloads | null>(
    AUTOMATED_FORECAST_CACHE_MAX_ENTRIES,
    nowMs,
  );
  payloadCaches.set(fetcher, created);
  return created;
}

/** Keyed by site alone: one response holds the whole series, and the cached promise is shared in flight. */
function payloadCacheKey(point: ForecastPoint) {
  return `${point.latitude}:${point.longitude}`;
}

export type CrewPrediction = {
  conditionsSummary: string | null;
  waterTemperatureC: number | null;
  visibilityMeters: number | null;
  surfaceConditions: string | null;
};

export function hasCrewPrediction(prediction: CrewPrediction) {
  return Boolean(
    prediction.conditionsSummary ||
      prediction.waterTemperatureC !== null ||
      prediction.visibilityMeters !== null ||
      prediction.surfaceConditions,
  );
}

type MarineResponse = {
  hourly?: {
    time?: unknown;
    sea_surface_temperature?: unknown;
    wave_height?: unknown;
    wave_period?: unknown;
    wave_direction?: unknown;
    ocean_current_velocity?: unknown;
    ocean_current_direction?: unknown;
  };
};

type WeatherResponse = {
  hourly?: {
    time?: unknown;
    wind_speed_10m?: unknown;
    wind_gusts_10m?: unknown;
    wind_direction_10m?: unknown;
  };
  daily?: {
    time?: unknown;
    sunrise?: unknown;
    sunset?: unknown;
  };
};

export function shouldShowAutomatedForecast(startsAt: Date, now = nowDate()) {
  const leadTime = startsAt.getTime() - now.getTime();
  return leadTime > 0 && leadTime <= AUTOMATED_FORECAST_WINDOW_DAYS * MILLISECONDS_PER_DAY;
}

function numberAt(values: unknown, index: number) {
  if (!Array.isArray(values)) return null;
  const value: unknown = values[index];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function closestForecastIndex(times: unknown, target: Date) {
  if (!Array.isArray(times) || times.length === 0) return null;
  let closestIndex: number | null = null;
  let closestDistance = Number.POSITIVE_INFINITY;
  for (const [index, time] of times.entries()) {
    if (typeof time !== "number" || !Number.isFinite(time)) continue;
    const distance = Math.abs(time * 1_000 - target.getTime());
    if (distance < closestDistance) {
      closestIndex = index;
      closestDistance = distance;
    }
  }
  return closestIndex;
}

/** Waves are reported as the direction they come from (Open-Meteo, ECMWF `mwd`, NOAA `DIRPW`); the ICU "from" depends on it. */
function cardinalDirection(degrees: number): CardinalDirection {
  const index = Math.round(degrees / 45);
  // `%` alone keeps the sign of a negative dividend, and Open-Meteo has been
  // seen returning a small negative bearing rather than clamping to [0, 360).
  const wrapped =
    ((index % CARDINAL_DIRECTIONS.length) + CARDINAL_DIRECTIONS.length) %
    CARDINAL_DIRECTIONS.length;
  return CARDINAL_DIRECTIONS[wrapped] ?? "n";
}

function surfaceConditions(
  waveHeight: number | null,
  wavePeriod: number | null,
  waveDirection: number | null,
): AutomatedSurfaceConditions | null {
  // Wave height is the reading that makes the other two mean anything: a period
  // and a bearing with no height describe the shape of a sea nobody can feel.
  if (waveHeight === null) return null;
  return {
    waveHeightMeters: waveHeight,
    waveDirection: waveDirection === null ? null : cardinalDirection(waveDirection),
    wavePeriodSeconds: wavePeriod === null ? null : Math.round(wavePeriod),
  };
}

/**
 * Both providers' answers for one site, from a five-minute cache. Neither a
 * failure nor a half answer is remembered: a missing weather half would
 * silence the high-wind row for every departure to the site.
 */
function providerPayloads(point: ForecastPoint, fetcher: Fetch): Promise<ProviderPayloads | null> {
  const key = payloadCacheKey(point);
  return payloadCacheFor(fetcher).getOrLoad(key, () => requestProviderPayloads(point, fetcher), {
    ttlMs: AUTOMATED_FORECAST_CACHE_TTL_MS,
    shouldCache: (payloads) => Boolean(payloads?.marine && payloads.weather),
  });
}

async function providerAnswer(
  response: Response,
): Promise<{ hourly?: Record<string, unknown>; daily?: Record<string, unknown> } | null> {
  const answer: unknown = await response.json().catch(() => null);
  if (!isRecord(answer)) return null;
  const { hourly, daily } = answer;
  return {
    ...(isRecord(hourly) ? { hourly } : {}),
    ...(isRecord(daily) ? { daily } : {}),
  };
}

async function requestProviderPayloads(
  point: ForecastPoint,
  fetcher: Fetch,
): Promise<ProviderPayloads | null> {
  const marineParams = new URLSearchParams({
    latitude: String(point.latitude),
    longitude: String(point.longitude),
    hourly:
      "sea_surface_temperature,wave_height,wave_period,wave_direction,ocean_current_velocity,ocean_current_direction",
    forecast_days: String(AUTOMATED_FORECAST_WINDOW_DAYS),
    timeformat: "unixtime",
  });

  const weatherParams = new URLSearchParams({
    latitude: String(point.latitude),
    longitude: String(point.longitude),
    hourly: "wind_speed_10m,wind_gusts_10m,wind_direction_10m",
    daily: "sunrise,sunset",
    wind_speed_unit: "kn",
    forecast_days: String(AUTOMATED_FORECAST_WINDOW_DAYS),
    timeformat: "unixtime",
  });

  try {
    const [marineRes, weatherRes] = await Promise.all([
      fetcher(`https://marine-api.open-meteo.com/v1/marine?${marineParams}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(4_000),
      }).catch(() => null),
      fetcher(`https://api.open-meteo.com/v1/forecast?${weatherParams}`, {
        cache: "no-store",
        signal: AbortSignal.timeout(4_000),
      }).catch(() => null),
    ]);

    const [marine, weather] = await Promise.all([
      marineRes?.ok ? providerAnswer(marineRes) : null,
      weatherRes?.ok ? providerAnswer(weatherRes) : null,
    ]);
    if (!marine?.hourly && !weather?.hourly) return null;
    return { marine, weather };
  } catch {
    return null;
  }
}

/**
 * Returns a planning forecast without persisting it to a trip. A short-lived
 * in-process cache avoids asking Open-Meteo twice for the same site while
 * keeping the automatic fallback separate from the crew's dated, published
 * briefing.
 */
export async function fetchAutomatedMarineForecast(
  point: ForecastPoint,
  startsAt: Date,
  fetcher: Fetch = fetch,
): Promise<AutomatedMarineForecast | null> {
  // Browser tests exercise our full Next/database stack, but must not wait on or depend on a
  // third-party forecast. Passing an explicit fetcher still exercises the adapter in unit tests.
  if (externalHttpBlocked(liveEnvironment(), fetcher)) return null;

  const payloads = await providerPayloads(point, fetcher);
  return payloads ? forecastAt(payloads, startsAt) : null;
}

/** A dive site as far as the outlook cares: its pinned coordinates, when there are any. */
export type ForecastSite = { forecastLatitude: number | null; forecastLongitude: number | null };

/**
 * The automated outlook for a departure from `site`: null when the site has no pin, when the
 * departure is outside the forecast window, or on any provider failure. It never rejects, so a
 * page can start it without awaiting and stream the answer in behind a `<Suspense>`.
 */
export function automatedForecastForDeparture(
  site: ForecastSite | null | undefined,
  startsAt: Date,
): Promise<AutomatedMarineForecast | null> {
  if (!site || site.forecastLatitude === null || site.forecastLongitude === null) {
    return Promise.resolve(null);
  }
  if (!shouldShowAutomatedForecast(startsAt)) return Promise.resolve(null);
  const point = { latitude: site.forecastLatitude, longitude: site.forecastLongitude };
  return fetchAutomatedMarineForecast(point, startsAt).catch(() => null);
}

/** The departure's own hour, read out of both providers' answers for its site. */
function forecastAt(
  { marine: marinePayload, weather: weatherPayload }: ProviderPayloads,
  startsAt: Date,
): AutomatedMarineForecast | null {
  const hourlyTimes = marinePayload?.hourly?.time ?? weatherPayload?.hourly?.time;
  const index = closestForecastIndex(hourlyTimes, startsAt);
  if (index === null) return null;
  const unixTime = numberAt(hourlyTimes, index);
  if (unixTime === null) return null;

  let temperature: number | null = null;
  let surface: AutomatedSurfaceConditions | null = null;
  let current: AutomatedCurrent | null = null;

  if (marinePayload?.hourly) {
    temperature = numberAt(marinePayload.hourly.sea_surface_temperature, index);
    surface = surfaceConditions(
      numberAt(marinePayload.hourly.wave_height, index),
      numberAt(marinePayload.hourly.wave_period, index),
      numberAt(marinePayload.hourly.wave_direction, index),
    );
    const currentVel = numberAt(marinePayload.hourly.ocean_current_velocity, index);
    const currentDir = numberAt(marinePayload.hourly.ocean_current_direction, index);
    if (currentVel !== null) {
      const currentKnots = Math.round(currentVel * 0.54 * 10) / 10;
      current = {
        velocityKnots: currentKnots,
        direction: currentDir === null ? null : cardinalDirection(currentDir),
      };
    }
  }

  let wind: AutomatedWind | null = null;
  let sun: AutomatedSun | null = null;

  if (weatherPayload?.hourly) {
    const windSpeed = numberAt(weatherPayload.hourly.wind_speed_10m, index);
    const windGusts = numberAt(weatherPayload.hourly.wind_gusts_10m, index);
    const windDir = numberAt(weatherPayload.hourly.wind_direction_10m, index);
    if (windSpeed !== null) {
      wind = {
        speedKnots: Math.round(windSpeed),
        gustsKnots: windGusts === null ? null : Math.round(windGusts),
        direction: windDir === null ? null : cardinalDirection(windDir),
      };
    }
  }

  if (weatherPayload?.daily) {
    const dailyTimes = weatherPayload.daily.time;
    const dailyIndex = closestForecastIndex(dailyTimes, startsAt);
    if (dailyIndex !== null) {
      const sunriseTime = numberAt(weatherPayload.daily.sunrise, dailyIndex);
      const sunsetTime = numberAt(weatherPayload.daily.sunset, dailyIndex);
      if (sunriseTime !== null || sunsetTime !== null) {
        sun = {
          sunrise: sunriseTime !== null ? new Date(sunriseTime * 1_000) : null,
          sunset: sunsetTime !== null ? new Date(sunsetTime * 1_000) : null,
        };
      }
    }
  }

  if (temperature === null && surface === null && wind === null && current === null) return null;

  return {
    waterTemperatureC: temperature === null ? null : Math.round(temperature),
    surface,
    wind,
    current,
    sun,
    source: "Open-Meteo marine forecast",
    validAt: new Date(unixTime * 1_000),
  };
}

/**
 * A fixed forecast for the e2e fleet and an offline dev server, which have no
 * route to Open-Meteo: a light easterly and small seas in warm water, so the
 * visual baseline has numbers on screen. Never served in a real deployment;
 * the caller asks `runtimeMode().syntheticFixtures` first.
 */
export function fixtureMarineForecast(validAt: Date): AutomatedMarineForecast {
  const day = new Date(validAt);
  day.setUTCHours(0, 0, 0, 0);
  return {
    waterTemperatureC: 25,
    surface: { waveHeightMeters: 0.5, waveDirection: "e", wavePeriodSeconds: 6 },
    wind: { speedKnots: 9, gustsKnots: 13, direction: "ne" },
    current: null,
    sun: {
      sunrise: new Date(day.getTime() + 10.5 * 3_600_000),
      sunset: new Date(day.getTime() + 24.25 * 3_600_000),
    },
    source: "Open-Meteo marine forecast",
    validAt,
  };
}
