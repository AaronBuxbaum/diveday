/** A shop-configured charge collected for a third party, such as a park. */
import { z } from "zod";
import { isRecord } from "@/lib/platform/unknown-value";

export const passThroughFeeShape = z.strictObject({ name: z.string(), amountCents: z.number() });
export type PassThroughFee = z.infer<typeof passThroughFeeShape>;

/**
 * Validate a JSON setting at the boundary before it reaches Stripe. Invalid
 * settings fail closed to no fee; a malformed setting must never create an
 * arbitrary line item or a negative charge.
 */
export function parsePassThroughFee(value: unknown): PassThroughFee | null {
  if (!isRecord(value) || typeof value.name !== "string") return null;
  const name = value.name.trim().slice(0, 120);
  const { amountCents } = value;
  if (!name || typeof amountCents !== "number" || !Number.isInteger(amountCents)) return null;
  if (amountCents <= 0 || amountCents > 1_000_000) return null;
  return { name, amountCents };
}

export function passThroughTotalCents(fee: PassThroughFee | null, diverCount: number): number {
  if (!fee || !Number.isInteger(diverCount)) return 0;
  return fee.amountCents * Math.max(0, diverCount);
}
