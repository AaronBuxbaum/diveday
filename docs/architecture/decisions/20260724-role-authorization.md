# 20260724-role-authorization — Role boundaries on five staff surfaces

- **Status:** Accepted (presentation contract for the four standalone-page surfaces — waivers,
  reports, export, import — superseded by [20260724-role-gated-surfaces-hide-not-explain](20260724-role-gated-surfaces-hide-not-explain.md);
  the five predicates and both-layer enforcement below are unchanged)
- **Date:** 2026-07-24

## Context

DiveDay's staff roles (`owner`, `manager`, `instructor`, `divemaster`, `captain`, `crew`) all
resolved to a single `isStaff` gate for almost every staff surface: any signed-in staff member
could reach payment settings, issue refunds, edit the waiver template, delete a diver, and
configure trips. The [2026-07-24 staff-session/capability codebase review](20260724-staff-session-and-capability-migration-policy.md#context)
raised this as an open human-owned decision, because the product language implies a split — owners
and managers configure money and policy, instructors own course sessions, and captains/crew/divemasters
run the day on the water — that the code did not enforce. The product owner decided (H-20260724-staff-role-reach, 2026-07-24)
that yes, real boundaries are needed on five surfaces.

The existing accountable-role gates — `can(…, "exportShopData")` / `can(…, "importShopData")` /
`can(…, "viewShopReports")`, all owner/manager (see [full-shop-export](20260722-full-shop-export.md),
[contact-importer](20260723-contact-importer.md), [owner-reporting](20260723-owner-reporting.md)) —
already establish the pattern this decision extends.

## Decision

Add five role predicates to `src/lib/accounts/authz.ts`, each guarding one surface, and enforce each in
**both** layers the codebase already uses: the page that renders the surface and the server
action(s) that mutate it, never one alone ([20260824-migrate-staff-auth-to-better-auth](20260824-migrate-staff-auth-to-better-auth.md)). The UI additionally hides the control from
roles that lack it, so a crew member is never shown a button they would be bounced from — but
hiding is presentation, not a security layer.

Enforcement checks the person's **live** roles, re-read from the database, not the roles baked into
the JWT — mirroring the export/import/reports surfaces (`canPerson(…, "viewShopReports")`). A shared
`loadActiveStaffRoles(db, shopId, personId)` in `src/db/accounts/authz.ts` loads the person (not deleted),
their account (active), and their `person_roles`, and each surface's `canPerson(…, "managePaymentSettings")`
/ `canPerson(…, "refund")` / `canPerson(…, "manageWaiverTemplates")` / `canPerson(…, "deleteDiver")` /
`canPerson(…, "configureTrips")` applies the matching predicate to that live set. So a manager demoted,
disabled, or deleted mid-session loses these surfaces immediately, closing the same revocation
window H-20260724-staff-disable-latency left open for ordinary mutations but which money, legal text, and roster deletion are
too sensitive to keep. A denied staff member is authenticated but not allowed: pages render a
warning `ShopNotice` in place of the control (no redirect, matching reports/export/import), route
handlers return 403, and server actions refuse (early return or an error state).

| Surface | Predicate | Roles admitted |
| --- | --- | --- |
| Payment settings (Stripe Connect, rental catalog/prices) | `can(…, "managePaymentSettings")` | owner, manager |
| Refunds (money leaving the account) | `can(…, "refund")` | owner, manager |
| Waiver templates (the legal instrument) | `can(…, "manageWaiverTemplates")` | owner, manager |
| Diver deletion (soft-delete a person, freeing their email) | `can(…, "deleteDiver")` | owner, manager |
| Trip *definition* (create, edit details, admission requirements, whole-series ops, reinstate) | `can(…, "configureTrips")` | owner, manager, instructor |

Trip *definition* opens to instructors because course sessions and their admission rules are
instructor-owned work; the other four stay owner/manager because they are money, a legal document,
or an irreversible-feeling roster change. Captains, crew, and divemasters keep every *operating*
surface — the roster, check-in, manifest, roll call, gear packing, readiness — which none of these
predicates touch.

The trip gate is drawn deliberately at *definition*, not "everything on the trip Overview". Three
Overview actions the glossary assigns to the day-of crew stay on `requireStaffSession` (open to all
staff), because a fun charter crewed by a captain and a divemaster with no instructor aboard must
still be able to run its day:

- **Predicted conditions** (`saveConditionsAction` / `clearConditionsAction`) — the crew who were on
  the water record water temp, visibility, and surface state; the glossary makes this a crew
  observation and gives the crew the go/no-go call.
- **Day-of crew assignment** (`saveCrewAction`) — the crew list is part of the manifest, a legal
  safety document, and must stay truthful when the on-water lead swaps a sick divemaster or a second
  captain at the dock.
- **A single trip's weather cancellation** (`cancelTripAction`) — the crew's go/no-go call, taking
  today's charter off the board so booked divers are notified. It only flips trip status; no money
  moves (per-booking refunds stay on the owner/manager path). Reinstating a trip and cancelling a
  whole recurring series are bulk schedule management and stay `can(…, "configureTrips")`.

So `can(…, "configureTrips")` guards trip *definition* and bulk schedule management; the day-of operating
actions above are not gated by it. This split came out of the `dive-domain-expert` review, which
flagged the first cut as one notch too wide.

## Amendment 2026-12-23: a front desk role

Aaron chose on 2026-12-19 (issue #5078) to add `desk`. A counter hire had to be filed as `crew`, which put them in every crew picker, or as `manager`, which let them refund, delete divers, read reports and change settings.

- **It holds what every staffer holds** (`STAFF_ROLES`) **plus `manageOrders`**: raising an invoice is how the counter takes money that is not already in hand. It has no other row of `PERMISSIONS`.
- **It cannot refund, and it cannot void a paid counter order.** That void takes the money off Reports, so it moved from `manageOrders` to `refund`. Voiding an unpaid invoice stays with `manageOrders`.
- **It cannot crew a boat.** `CREWING_ROLES` is `STAFF_ROLES` without it, and every write that puts a person on a departure reads that list: the picker's assign, the whole-crew save, a move, a series' standing crew, and a crew member's own ask. Taking somebody off reads `STAFF_ROLES`, so a person refiled to the desk can still come off a boat they were on. They are not taken off on their own.
- **Its Today is the whole shop's day with the counter's rows** (`KIND_AUDIENCE`): cards, waivers, money owed, emergency contacts, rentals, work orders, messages, and a person not back aboard. The boat's prep, crew clashes and medical reviews are not in it.
- **Held beside another role, it adds and never takes away**, as every role does: a captain who also works the counter still crews.

## Alternatives considered

- **A general permission matrix / RBAC table in the database.** Overkill for six fixed roles and
  five surfaces, and it would move the policy out of typed code (where `pnpm typecheck` proves every
  surface is covered) into data. Predicate functions keep the rules greppable and unit-tested.
- **Route guard only.** Rejected by [20260824-migrate-staff-auth-to-better-auth](20260824-migrate-staff-auth-to-better-auth.md) — the proxy/route layer is never the sole gate; a
  server action reachable by a crafted POST must re-check. Both layers, always.
- **Hide the UI only.** Hiding is a courtesy, not a control: the action must refuse regardless of
  what the client rendered.

## Consequences

- Six roles now diverge in what they can reach. Existing e2e sign-ins use the owner, so most specs
  are unaffected; a role-lens e2e exercises a crew member being denied the five surfaces and an
  instructor being allowed trip config but denied the money/legal ones.
- Enforcement is safety- and money-adjacent, so this change carries a `security-reviewer` and a
  `dive-domain-expert` review before merge (AGENTS.md hard rules).
- New staff surfaces must consciously pick a gate: default to `requireStaffSession` (any staff) only
  when the surface is genuinely operating-crew work; anything touching money, legal text, roster
  deletion, or trip definition picks the matching predicate here.
