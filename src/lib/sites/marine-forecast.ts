import { liveEnvironment } from "@/lib/platform/env";
import { externalHttpBlocked, type Fetch } from "@/lib/platform/seam";
import { AsyncTtlCache } from "@/lib/platform/ttl-lru";
import { nowDate, nowMs } from "@/lib/time/clock";
/** Open-Meteo supplies sea-surface temperature only ten days ahead. */
export const AUTOMATED_FORECAST_WINDOW_DAYS = 10;

const MILLISECONDS_PER_DAY = 86_400_000;

type ForecastPoint = { latitude: number; longitude: number };

/**
 * The eight-point compass, as codes. Not "N"/"NE": those read as English
 * abbreviations but are not universal — Spanish writes O for west and SO/NO for
 * the two corners that touch it, so a hard-coded "W" is a wrong word, not a
 * neutral symbol. The bundle turns each code into the reader's own compass
 * (`src/i18n/unit-labels.ts`).
 */
export const CARDINAL_DIRECTIONS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"] as const;
export type CardinalDirection = (typeof CARDINAL_DIRECTIONS)[number];

/**
 * What the marine model says the sea surface will be doing, in the units it is
 * published in. Numbers and codes only: the shop's own `depth_unit` decides
 * whether a crew reads 0.7 m or 2 ft, and that is a shop preference already on
 * `shops.depth_unit` — never a second setting of the forecast's own, and never
 * a sentence composed down here (DOM-L2, AGENTS.md — `src/lib` returns codes).
 */
export type AutomatedSurfaceConditions = {
  /**
   * **Significant wave height** — the mean of the highest third, which is what
   * every wave model behind Open-Meteo (ECMWF WAM, MFWAM, NOAA GFS-Wave)
   * publishes and what a marine forecast means by "seas". Individual sets run
   * roughly 1.5–2× this, so the copy says "2 ft seas" rather than "2 ft waves":
   * the second reads as a ceiling, and it is an average.
   */
  waveHeightMeters: number;
  waveDirection: CardinalDirection | null;
  wavePeriodSeconds: number | null;
};

export type AutomatedWind = {
  speedKnots: number;
  gustsKnots: number | null;
  direction: CardinalDirection | null;
};

export type AutomatedCurrent = {
  velocityKnots: number;
  direction: CardinalDirection | null;
};

export type AutomatedSun = {
  sunrise: Date | null;
  sunset: Date | null;
};

/**
 * How the sea will *read* to a diver, as a code.
 *
 * The raw model output — "0.6 m seas from SE · 5 s period" — is three numbers
 * that mean something precise to a captain and nothing at all to the person
 * deciding whether to bring a seasickness tablet. Significant wave height is
 * itself a statistic (the mean of the highest third), a bearing on a diver's
 * booking page answers a question nobody asked, and a period in seconds is
 * meaningless without knowing what to compare it to. So the numbers stay in the
 * model and the page gets a reading.
 *
 * Ordered calmest to roughest, because the period adjustment below is a step
 * along this list.
 */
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
 * Significant wave height (metres) at or above which each band starts, in the
 * same order as `SEA_STATES` minus its first entry — anything below the first
 * threshold is `glassy`.
 *
 * These are DiveDay's own working estimates for a recreational reef/wreck day,
 * not a standard and not a captain's numbers. Nobody who runs a boat has read
 * them. They are reasoned rather than sourced: the Douglas and WMO sea-state
 * scales exist, but they are coarse exactly where a dive day is decided (their
 * "smooth" band spans 0.1–0.5 m and their "slight" spans 0.5–1.25 m, which is
 * the whole range between a pleasant morning and a boat full of sick divers)
 * and they run to states no recreational trip sails in — so these split that
 * middle finely and collapse the top.
 *
 * What would move them is a working dive professional reading the six bands
 * against their own water and saying where the boundaries actually fall. Until
 * then, treat the numbers as a considered guess that has held up, not as fact.
 *
 * That reading is now a scheduled conversation rather than an open question in
 * the follow-up register: section C2 of the pilot first-call script
 * (`docs/product/pilot-kit/first-call-script.md`) carries the table and the
 * three questions to ask, for the calls H-20261025-product-has-never-had/H-20261025-name-first-three-pilot are about. Answers land back
 * here, in the two period constants below, and in the boundary rows of
 * `marine-forecast.test.ts`.
 *
 * None of this is or may become a boarding gate. The reading informs a diver
 * planning their day; readiness and trip admission never read it, and the crew
 * make the go/no-go call at the dock.
 */
const SEA_STATE_THRESHOLDS_M: readonly number[] = [0.2, 0.5, 0.9, 1.5, 2.5];

/**
 * Wave *period* is what makes two seas of the same height feel different, so it
 * is the one correction applied to the height band.
 *
 * A short period is wind chop still being made by the wind that is on you now:
 * steep, close together, and slappy — the sea that makes a boat ride miserable
 * and a surface swim hard. A long period is swell that has travelled, arriving
 * as a slow rise and fall the boat rides over. Same height, one band apart in
 * how it reads.
 *
 * The two pivots and the size of the correction are estimates on the same
 * footing as the height bands above: the *direction* is uncontroversial, the
 * magnitude — a whole band, at 5 s and 9 s — is DiveDay's guess, unreviewed by
 * anyone who reads real water for a living. A dive professional's read is what
 * would change them. Like the bands, this only informs; it gates nothing.
 */
const SHORT_PERIOD_SECONDS = 5;
const LONG_PERIOD_SECONDS = 9;

/**
 * The plain reading of an automated sea forecast, or `null` when there is
 * nothing to read.
 *
 * Softening for a long period stops at `calm`, never `glassy`: a two-metre
 * groundswell rolling in every twelve seconds is a comfortable ride and is not
 * a mirror, and calling it one would be the forecast telling a diver something
 * they can disprove by looking at the water.
 */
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

/**
 * **Keyed by site alone.** Each provider answers the whole ten-day hourly
 * series in one response, so every departure to one site — three boats at three
 * hours on one morning — reads its own hour from the same answer. The entry is
 * the promise itself, so callers arriving together (Today reads every
 * departure's forecast at once) share the one request in flight.
 */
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
  const value = values[index];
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

/**
 * **Coming from, not going toward.** Open-Meteo documents this verbatim ("wave
 * directions are always reported as the direction the waves come from; 0° =
 * from north"), matching the oceanographic convention its upstream models use
 * — ECMWF's `mwd` and NOAA's `DIRPW` both say the same — and matching what a
 * crew says out loud on a dock. The *toward* convention exists, but it belongs
 * to current direction, not waves. Written down here because the word "from"
 * lives in an ICU template two modules away, which is how a future reader
 * "fixes" it to the wrong one.
 */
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
 * Both providers' answers for one site: from the five-minute in-process cache
 * when one is there or in flight, otherwise one request to each. A failure is
 * never remembered, and neither is half an answer: an entry where either
 * provider came back empty leaves as soon as it resolves, so the caller that
 * asked gets what there is and the next render asks again. The wind lives in
 * the weather half, so a remembered half answer would silence the high-wind
 * row for every departure to the site for five minutes.
 */
function providerPayloads(point: ForecastPoint, fetcher: Fetch): Promise<ProviderPayloads | null> {
  const key = payloadCacheKey(point);
  return payloadCacheFor(fetcher).getOrLoad(key, () => requestProviderPayloads(point, fetcher), {
    ttlMs: AUTOMATED_FORECAST_CACHE_TTL_MS,
    shouldCache: (payloads) => Boolean(payloads?.marine && payloads.weather),
  });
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
      marineRes?.ok ? (marineRes.json() as Promise<MarineResponse>).catch(() => null) : null,
      weatherRes?.ok ? (weatherRes.json() as Promise<WeatherResponse>).catch(() => null) : null,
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
