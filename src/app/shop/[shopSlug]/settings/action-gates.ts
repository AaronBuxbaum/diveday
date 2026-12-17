import { canPersonManagePaymentSettings, canPersonManageShopSettings } from "@/db/accounts/authz";
import type { ActionGate } from "@/features/platform/server-action";

/*
 * -------------------------------------------------------------------------- * Shop settings
 * mutations
 */

/**
 * **Every** mutation on the settings pages is owner/manager work, re-checked
 * against live roles rather than the roles baked into the JWT at sign-in.
 *
 * Hiding the page is a courtesy, never the gate: a server action is a POST
 * endpoint whose id ships to any browser that has ever rendered the form, so
 * without this a demoted staffer — or anyone who kept an old page open — could
 * still rewrite the shop's timezone, address, or packing list.
 */
export const SETTINGS_GATE: ActionGate = {
  allow: canPersonManageShopSettings,
  refusal: { notice: "not-authorized", landing: ["settings"] },
};

/**
 * Payment settings (Stripe Connect, the rental catalog and prices, packages)
 * are owner/manager work (H-20260724-staff-role-reach, ADR
 * 20260724-role-authorization), re-checked against live roles. Narrower than
 * {@link SETTINGS_GATE} by intent rather than by effect — the two resolve to
 * the same roles today, and each states its own reason so one can move
 * without silently dragging the other.
 */
export const PAYMENT_SETTINGS_GATE: ActionGate = {
  allow: canPersonManagePaymentSettings,
  refusal: { notice: "not-authorized", landing: ["settings"] },
};

/** Both gates, in the order the rental catalog and Stripe have always asked them. */
export const SETTINGS_AND_PAYMENT_GATES = [SETTINGS_GATE, PAYMENT_SETTINGS_GATE] as const;
