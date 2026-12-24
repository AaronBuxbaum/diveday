import { z } from "zod";

/** Departure-pass snapshots contain only facts a diver may show to somebody else. */
export type WalletPlatform = "apple" | "google";
const passField = z.strictObject({ key: z.string(), label: z.string(), value: z.string() });
export type PassField = z.infer<typeof passField>;
export const passContent = z.strictObject({
  shopName: z.string(),
  description: z.string(),
  headerFields: z.array(passField),
  primaryFields: z.array(passField),
  secondaryFields: z.array(passField),
  auxiliaryFields: z.array(passField),
  backFields: z.array(passField),
  relevantDate: z.string(),
  expirationDate: z.string(),
  backgroundColor: z.string(),
  foregroundColor: z.string(),
  hexBackgroundColor: z.string(),
  voided: z.boolean(),
});
export type PassContent = z.infer<typeof passContent>;
