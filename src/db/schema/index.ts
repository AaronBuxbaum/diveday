/**
 * The schema, one module per domain, re-exported here so `@/db/schema` and
 * `./schema` imports read the whole of it. This file is also what both drizzle
 * configs consume through the migration barrel. That barrel temporarily keeps
 * one retired physical column which the running app no longer selects.
 *
 * The domain spine. Multi-tenant from day one: every domain table carries
 * shop_id (ADR-0005, docs/architecture/overview.md). People get roles, not
 * types — a person can be staff and a diver (docs/product/glossary.md).
 */

export * from "./accounts";
export * from "./activity";
export * from "./assists";
export * from "./billing";
export * from "./boat-safety-snapshots";
export * from "./boats";
export * from "./booking-referrals";
export * from "./bookings";
export * from "./capabilities";
export * from "./certifications";
export * from "./checkout-bookings";
export { accentBlind, digitsOnly } from "./columns";
export * from "./computer-dives";
export * from "./conservation";
export * from "./core";
export * from "./course-elearning-codes";
export * from "./course-forms";
export * from "./courses";
export * from "./crew";
export * from "./currency";
export * from "./deals";
export * from "./departure-desk";
export * from "./dive-day";
export * from "./dive-package-purchases";
export * from "./dive-packages";
export * from "./dive-sites";
export * from "./erasure";
export type { RetainedTable } from "./facts";
export * from "./funnel";
export * from "./gear";
export * from "./group-lists";
export * from "./imported-payments";
export * from "./incidents";
export * from "./integrations";
export * from "./interests";
export * from "./notifications";
export * from "./offline-manifests";
export * from "./orders";
export * from "./passkeys";
export * from "./payments";
export * from "./person-roles";
export * from "./platform-health";
export * from "./rate-limits";
export * from "./recovery-activities";
export * from "./retention";
export * from "./reviews";
export * from "./safety-drills";
export * from "./seat-source";
export * from "./site-analytics";
export * from "./stripe-accounts";
export * from "./stripe-webhook-events";
export * from "./trip-credit";
export * from "./trip-help-requests";
export * from "./trip-sightings";
export * from "./trips";
export * from "./user-accounts";
export * from "./waivers";
export * from "./wallet-passes";
export * from "./website-setup";
export * from "./weekly-digest";
export * from "./work-order-follow-up";
export * from "./work-orders";
