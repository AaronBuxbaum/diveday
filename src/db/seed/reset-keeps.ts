export const RESET_KEEPS: Readonly<Record<string, string>> = {
  shops: "the shop itself survives a schedule reset — that is the whole point",
  boats: "shop settings, outside the resettable schedule",
  trip_lenses:
    "the shop’s own words for a kind of day — vocabulary is settings, not schedule, and the reset rebuilds the board rather than the words",
  dive_packages: "the shop’s own price list of packages — settings, not schedule",
  pre_departure_checklist_items: "the shop’s own checklist lines — settings, not schedule",
  shop_backup_destinations: "seeded by the stable half (seedBackup); a reset would not restore it",
  shop_backup_deliveries: "delivery history for those bundles, seeded alongside the destination",
  shop_integrations: "provider credentials and linkage, outside the resettable schedule",
  integration_sync_records:
    "the provider idempotency map, which belongs to the connection above; clearing it would create a second provider customer for a diver already synced",
  shop_whatsapp_accounts: "shop settings, outside the resettable schedule",
  shop_subscriptions:
    "what the shop pays DiveDay, set by a person or Stripe's webhook — never by a demo visitor, so nothing for a reset to restore",
  pricing_volume_statements:
    "the percent plan's monthly fee basis, written by the pricing cron for real shops only — a demo is never billed, so a reset has nothing to restore",
  shop_contact_email_confirmation_tokens:
    "the front-desk address's own proof of ownership — settings, not schedule",
  whatsapp_delivered_usage: "provider accounting, not resettable schedule state",
  email_bounces:
    "DiveDay's record of mail SES bounced, pruned by retention, not by a reset; a demo mails only the simulator's success address",
  claude_usage:
    "the shop's Claude spend this month, which the cap reads; a reset must not refill it",
  assist_results: "derived answers about the shop's reviews and week; a reset must not re-ask",
  claude_call_content: "the shop's Claude debugging text, kept with the usage rows it hangs off",
  claude_call_content_erasures:
    "the shop's erasure stamp, which a reset must not forget, or a call in flight across it could keep an erased diver's words",
  website_setup_drafts: "the shop's website reading, which a schedule reset does not touch",
  offline_review_refusals:
    "refused confirmation IDs survive schedule resets so an old request cannot later write",
  shop_milestones:
    "DiveDay's own activation bookkeeping, written only for real shops (never a demo), so a schedule reset has none to clear",
  account_passkeys: "staff authentication survives schedule reset; purged accounts cascade it",
  account_passkey_challenges:
    "staff ceremonies survive schedule reset; purged accounts cascade them",
  account_sign_in_challenges:
    "stable staff pending sign-ins survive a schedule reset; purged accounts cascade them",
  platform_signals: "DiveDay's own operations readings, with no shop and nothing to reset",
  weekly_digest_sends: "ON DELETE CASCADE from people clears a purged person's claims",
};

type PurgedBy = Readonly<Record<string, "person" | "account">>;

export const RESET_PERSON_SCOPED: Readonly<Record<string, { purgedBy: PurgedBy; why: string }>> = {
  people: {
    purgedBy: { id: "person" },
    why: "the stable staff stay so a demo session stays signed in; everyone else goes",
  },
  person_roles: { purgedBy: { person_id: "person" }, why: "a purged person's roles go with them" },
  staff_shifts: {
    purgedBy: { person_id: "person" },
    why: "seeded once with the permanent staff; a purged person’s shifts go with them",
  },
  user_accounts: {
    purgedBy: { person_id: "person" },
    why: "a purged person's login goes with them",
  },
  account_sessions: {
    purgedBy: { user_account_id: "account" },
    why: "a purged person’s session goes with their login; stable staff sessions survive",
  },
  account_step_ups: {
    purgedBy: { user_account_id: "account" },
    why: "a purged person's step-ups go with their login",
  },
  account_security: {
    purgedBy: { user_account_id: "account" },
    why: "a purged person's security row goes with their login",
  },
  auth_provider_accounts: {
    purgedBy: { user_account_id: "account" },
    why: "a purged person's provider login goes with their login",
  },
  processor_erasure_obligations: {
    purgedBy: { person_id: "person", discharged_by_person_id: "person" },
    why: "names the erased person and whoever discharged it",
  },
};
