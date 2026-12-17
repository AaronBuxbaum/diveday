import { z } from "zod";

import { WEB_VITAL_NAMES, WEB_VITALS } from "./web-vitals";

/**
 * The `/api/vitals` request bodies, apart from `web-vitals.ts` so zod stays out of every route's
 * browser bundle; the constants stay there because `infra/lib/observability.test.ts` reads it by path.
 */

/** Public and unauthenticated, so every bound matters: an unbounded value lets a stranger move a p75 alarm. */
export const webVitalsBeaconSchema = z.object({
  url: z.string().trim().min(1).max(2_048),
  // An enum: a free-form field on a public endpoint lets a caller choose its cardinality.
  navigationType: z
    .enum(["navigate", "reload", "back-forward", "back-forward-cache", "prerender", "restore"])
    .optional(),
  metrics: z
    .array(
      z.object({
        name: z.enum(WEB_VITAL_NAMES),
        value: z.number().finite().nonnegative().max(3_600_000),
      }),
    )
    .min(1)
    .max(WEB_VITALS.length),
});

export type WebVitalsBeacon = z.infer<typeof webVitalsBeaconSchema>;

/** A settled staff mutation's duration; no URL or record id. */
export const mutationDurationBeaconSchema = z.object({
  mutations: z
    .array(
      z.object({
        action: z
          .string()
          .trim()
          .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
        durationMs: z.number().finite().nonnegative().max(600_000),
      }),
    )
    .min(1)
    .max(10),
});

export type MutationDurationBeacon = z.infer<typeof mutationDurationBeaconSchema>;
