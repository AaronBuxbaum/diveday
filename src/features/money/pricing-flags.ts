import {
  DEFAULT_PRICING_CONFIG,
  PRICING_BOUNDS,
  type PricingConfig,
} from "@/lib/money/billing/pricing-plans";
import { type Environment, liveEnvironment } from "@/lib/platform/env";
import { log } from "@/lib/platform/log";
import { entriesOf, keysOf, recordFrom } from "@/lib/platform/typed-record";

/**
 * PRICING_MONTHLY_CENTS (0–100000) and PRICING_BASIS_POINTS (0–1000).
 * Each omitted component keeps its own default (DEFAULT_PRICING_CONFIG: no monthly fee, one
 * percent), so "PRICING_MONTHLY_CENTS=0" never also turns the percent off. Turning a component off
 * is an explicit 0. Invalid values refuse the entire configuration.
 */

const NUMBER_VARIABLES = {
  PRICING_MONTHLY_CENTS: "monthlyCents",
  PRICING_BASIS_POINTS: "basisPoints",
} as const satisfies Record<string, keyof typeof PRICING_BOUNDS>;

type NumberVariable = keyof typeof NUMBER_VARIABLES;

export type PricingFlagsRead = {
  config: PricingConfig;
  /** The variables that were refused, in a fixed order; empty when every value was usable. */
  invalid: NumberVariable[];
};

/** Read both optional components. Pure: no logging, no cache. */
export function readPricingFlags(env: Environment): PricingFlagsRead {
  const values = recordFrom<NumberVariable, number | null>(keysOf(NUMBER_VARIABLES), () => null);
  const invalid: NumberVariable[] = [];
  for (const [name, bound] of entriesOf(NUMBER_VARIABLES)) {
    const raw = env[name]?.trim() ?? "";
    if (raw === "") {
      values[name] = null;
      continue;
    }
    const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
    const { min, max } = PRICING_BOUNDS[bound];
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      invalid.push(name);
      values[name] = null;
    } else {
      values[name] = value;
    }
  }
  if (invalid.length > 0) return { config: DEFAULT_PRICING_CONFIG, invalid };
  return {
    config: {
      monthlyCents: values.PRICING_MONTHLY_CENTS ?? DEFAULT_PRICING_CONFIG.monthlyCents,
      basisPoints: values.PRICING_BASIS_POINTS ?? DEFAULT_PRICING_CONFIG.basisPoints,
    },
    invalid: [],
  };
}

const warned = new Set<string>();
const announced = new Set<string>();

/**
 * The config this process runs on. A refusal is logged the first time each
 * distinct set of refused variables is seen, so a bad deploy says so once
 * rather than on every render; the effective terms are logged once per
 * distinct value, so the fee a deploy runs on is never a guess.
 */
export function pricingConfig(env: Environment = liveEnvironment()): PricingConfig {
  const read = readPricingFlags(env);
  const terms = `${read.config.monthlyCents}/${read.config.basisPoints}`;
  if (!announced.has(terms)) {
    announced.add(terms);
    log("pricing_flags.effective", "info", {
      monthlyCents: read.config.monthlyCents,
      basisPoints: read.config.basisPoints,
    });
  }
  if (read.invalid.length > 0) {
    const key = read.invalid.join(",");
    if (!warned.has(key)) {
      warned.add(key);
      log("pricing_flags.invalid", "warn", { variables: key });
    }
  }
  return read.config;
}
