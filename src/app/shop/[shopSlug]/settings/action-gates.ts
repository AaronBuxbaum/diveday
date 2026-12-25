import type { ActionGate, ActionGates } from "@/features/platform/server-action";
import type { TodayRefusalNotice } from "@/lib/platform/staff-notices";

/*
 * Shop settings mutations: every form on `./page-body.tsx` posts to an action in this folder's
 * `*-actions.ts` files, and each asks the gates below against live roles.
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
  allow: "manageShopSettings",
  refusal: { notice: "not-authorized", landing: ["settings"] },
};

/**
 * Payment settings (Stripe Connect, the rental catalog and prices, packages) are owner/manager work
 * (H-20260724-staff-role-reach, ADR 20260724-role-authorization), re-checked against live roles.
 */
export const PAYMENT_SETTINGS_GATE: ActionGate = {
  allow: "managePaymentSettings",
  refusal: { notice: "not-authorized", landing: ["settings"] },
};

/** Both gates, in the order the rental catalog and Stripe have always asked them. */
export const SETTINGS_AND_PAYMENT_GATES = [SETTINGS_GATE, PAYMENT_SETTINGS_GATE] as const;

const NOT_AUTHORIZED = "not-authorized";

const inSettings = (allow: ActionGate["allow"], ...page: string[]): ActionGate => ({
  allow,
  refusal: { notice: NOT_AUTHORIZED, landing: ["settings", ...page] },
});

export const weighSettings = () => SETTINGS_GATE;
export const importGate = () => inSettings("importShopData", "import");
export const eraseGate = () => inSettings("erasePersonalData");
export const waiverDraftGate = () => inSettings("manageWaiverTemplates", "waivers");

export const MESSAGING_GATES: ActionGates = [inSettings("manageMessagingSettings", "whatsapp")];

export const FEATURE_ROW_GATES = {
  payments: inSettings("managePaymentSettings", "features"),
  team: inSettings("manageStaffAccounts", "features"),
};

const onToday = (allow: ActionGate["allow"], notice: TodayRefusalNotice): ActionGates => [
  { allow, refusal: { notice } },
];

export const BACKUP_GATES = onToday("exportShopData", "backup-not-authorized");
export const BOOKKEEPER_GATES = onToday("exportShopData", "reports-not-authorized");
export const BILLING_GATES = onToday("manageBilling", "billing-not-authorized");
export const INTEGRATIONS_GATES = onToday("manageShopSettings", "integrations-not-authorized");
export const SETUP_GATES = onToday("manageShopSettings", "settings-not-authorized");
export const WAIVER_TEMPLATE_GATES = onToday("manageWaiverTemplates", "waivers-not-authorized");

export const backfillGate = (): ActionGate => ({
  allow: "backfillIntegrations",
  refusal: { notice: "earlier-not-owner", landing: ["settings", "integrations"] },
});
