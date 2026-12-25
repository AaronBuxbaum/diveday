// `instant = true` asserts that navigating *into* this page paints
// immediately — this segment's `loading.tsx`, with no request read above it.
// Since the staff shell became synchronous that holds for a cold,
// direct visit too: the shell's session, shop row and nav stream in beside the
// page from `ShopChrome` rather than above it, so the route gets a static
// shell and its own reads are the only ones the reader waits on. See ADR
// 20260804-instant-navigation.

import type { Shop } from "@/db/schema";
import {
  currencyFractionDigits,
  maxPriceMajor,
  minorToMajor,
  type ShopCurrency,
} from "@/lib/money/money";
import { formatMoneyCents, formatTimeZoneGeneric, weekdayNames } from "@/lib/time/format";
import { MAX_TRIP_DAYS, MIN_TRIP_DAYS } from "@/lib/trips/trip-days";
import type {
  BuilderMoreOptions,
  BuilderPriceInput,
  ScheduleBuilderContext,
} from "./ScheduleBuilder";

/** The rare half of the add panel: bounds the domain owns, and the reader's weekday names. */
export function scheduleBuilderMore(locale: string): BuilderMoreOptions {
  return {
    weekdayNames: weekdayNames(locale),
    minDays: MIN_TRIP_DAYS,
    maxDays: MAX_TRIP_DAYS,
  };
}

export function builderReader(
  locale: string,
  timeZone: string,
): Pick<ScheduleBuilderContext, "locale" | "timeZoneLabel" | "more"> {
  return {
    locale,
    timeZoneLabel: formatTimeZoneGeneric(locale, timeZone),
    more: scheduleBuilderMore(locale),
  };
}

/**
 * The add panel's price box in the shop's own currency, as the full trip form
 * has it: whole-number entry and a symbol-only placeholder for a zero-decimal
 * currency, where "$0.00" would be wrong twice over.
 */
export function builderPriceInput(currency: ShopCurrency, locale: string): BuilderPriceInput {
  const fractionDigits = currencyFractionDigits(currency);
  return {
    step: fractionDigits === 0 ? "1" : `0.${"0".repeat(fractionDigits - 1)}1`,
    max: maxPriceMajor(currency),
    placeholder: formatMoneyCents(0, currency, locale),
  };
}

export function priceInputWithDefaults(
  currency: ShopCurrency,
  defaults: Shop["tripDefaults"],
  locale: string,
): BuilderPriceInput {
  return {
    ...builderPriceInput(currency, locale),
    defaults: {
      deposit: defaults?.depositCents == null ? "" : minorToMajor(defaults.depositCents, currency),
      cancellation: defaults?.cancellationWindowHours ?? "",
      minimum: defaults?.minimumBookings ?? "",
      lensId: defaults?.lensId ?? "",
    },
  };
}
