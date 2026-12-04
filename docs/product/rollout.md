# Rollout plan — from working product to paying shops

The 0→1 go-to-market plan: the phases, the gates that must clear before each one, who has to be
talked to, and the concrete channels and examples to use. Written 2026-07-24 against the shipped
state in [shipped.md](shipped.md). This is a **living plan owned by the product owner**; when a
phase completes or a gate clears, update this doc and [human-decisions/](human-decisions/README.md) in
the same change.

Companions: [vision.md](vision.md) (what winning looks like),
[competitive-analysis.md](archive/assessments/competitive-analysis.md) and
[competitive-strategy.md](archive/assessments/competitive-strategy.md) (who we're up against and the
portability wedge), [marketing.md](marketing.md) (the public-page rulebook and claims policy),
[human-decisions/](human-decisions/README.md) (the gate register this plan sequences), and
[stakeholders/](stakeholders/README.md) (the per-discipline playbooks — exact contacts, briefing
packets, and question lists for every conversation this plan schedules). This plan sequences and
gates work; it does not describe features — for what a wedge item, punch-list fix, or pilot ask
actually *is*, see [features/](features/roadmap.md), the single home for feature detail.

## Where we stand

Reconciled 2026-11-10: there are no shops or pilot partners yet, confirmed by Aaron. The product
has substantial implemented scope; neither old missing-feature lists nor browser tests prove
real-shop adoption or launch readiness.

1. **Legal evidence:** contract/entity review before the first paid contract (#4212); Florida
   waiver/medical and typed-consent review before real use (#4213). Local typed signing and the
   indefinite-retention working default stay. Existing pilot-before-counsel permission does not
   turn either review into completed evidence.
2. **Operational evidence:** Aaron is the sole owner for secrets, backups, alerts and recovery;
   solo-owner risk is accepted for now. V-02/#4214, V-03/#4215 and V-04/#4216 must precede the first
   pilot departure. Reconcile counter-rental gas records for V-05. V-06/#4217 precedes a
   Spanish-speaking launch. Automated checks do not substitute for these human results.
3. **Commercial activation:** use [marketing.md](marketing.md) for current offer/claims. The
   configured $0/month + 3% activation remains #2948; do not revive the old $99 price below.
   Website work is a discussion, not an included custom-build service promise.

The detailed phase tactics and calendar windows below were written in July. Their dates are
historical planning targets, not current commitments or evidence of phase completion. Retain the
exit-criteria sequence, re-date it only with an owner plan, and use the linked issues for live
status. No outreach, agreement, account setup or provider activation is authorized by this plan.

The rollout is therefore sequenced as four phases, each with explicit entry/exit criteria. Do not
skip ahead: marketing that leans on an unproven safety claim, or a waiver flow without counsel
sign-off, converts our best differentiators into liabilities.

| Phase | What | Target window | Exit criterion |
| --- | --- | --- | --- |
| 0 — Get real | Legal, ops ownership, live credentials, field validation | now → ~6 weeks (early Sept 2026) | All launch-blocking gates cleared or consciously deferred |
| 1 — Design partners | 2–3 shops, free, concierge, weekly contact | Sept–Oct 2026 (in-season for real trips) | One shop runs whole dive days in DiveDay unprompted for 2+ consecutive weeks |
| 2 — Founding shops | Paid early access, capped cohort, switching funnel | Oct 2026 → DEMA (November) | 10–25 paying shops; first-month retention ≥ 90%; one public case study |
| 3 — Public launch | Self-serve, DEMA presence, press, review sites | Nov 2026 onward | Steady inbound signups without founder outreach |

## Phase 0 — get legally and operationally real (now → early Sept)

Everything here is a human conversation or an account setup, keyed to the
[decision register](human-decisions/README.md#decision-register). Work these in parallel; the critical
path is legal review (longest lead time) and the V-02 field test (needs a boat day).

### 0.1 Legal and policy (H-20260730-jurisdiction-waiver-text-medical, H-20260730-evidence-retention-period-deletion, H-20260724-current-typed-name-explicit, V-03) — start immediately, longest lead

- **Pick one operating jurisdiction and launch there only.** Recommendation: one US state with a
  dense shop population — Florida is the obvious first pick (the largest concentration of US dive
  operators and charter boats; year-round season). Every waiver/medical/retention question gets
  dramatically simpler with a single jurisdiction; expand jurisdiction-by-jurisdiction later.
- **Retain a recreational-liability attorney with scuba release experience.** Do not use a
  generalist. Ways to find one: DAN's (Divers Alert Network) risk-mitigation program maintains
  legal resources and can refer; the dive-industry insurance brokers (in the US, the
  PADI-endorsed broker historically Vicencia & Buckley / HUB International) work with these
  attorneys daily and will name names; DEMA membership includes access to business/legal resources.
  Deliverables to request, in one engagement: approved waiver template + medical questionnaire for
  the chosen jurisdiction (H-20260730-jurisdiction-waiver-text-medical), a retention/deletion policy for waivers and medical flags (H-20260730-evidence-retention-period-deletion),
  and a written opinion on whether typed-name + consent + timestamp suffices or a specialist
  e-signature provider is required (H-20260724-current-typed-name-explicit). Budget expectation: this is a review of existing
  artifacts, not drafting from scratch — the provisional baselines in
  [human-decisions/](human-decisions/README.md#provisional-implementation-defaults--verify-before-production)
  exist precisely to make this a short engagement.
- **Insurance conversation (same weeks):** pilot shops will ask whether using DiveDay affects
  their liability coverage. Have the answer ready: talk to at least one shop-side insurance broker
  (the shop's own broker, or the agency-endorsed ones above) about whether digitally signed
  releases and our evidence model (immutable versioned templates, typed consent, timestamps,
  append-only roll-call ledger) meet their underwriting expectations. A one-page "what your
  insurer will ask, and our answers" doc is a sales asset, not just diligence.

### 0.2 Operational ownership (H-20260724-vercel-selected-web-hosting, H-20260724-channel-sends-booking-waiver credentials, H-20260724-payment-deposit-cancellation-refund credentials)

Name a single accountable human (realistically the founder at this stage — the point is writing
it down) for each of:

- Production secrets, Neon backups, domain, and incident response (H-20260724-vercel-selected-web-hosting). Record the backup
  cadence and a restore rehearsal date. **Do the restore rehearsal once before the first pilot** —
  a backup that has never been restored is a hope, not a backup.
- **Stripe:** submit the live Stripe Connect platform application (`STRIPE_CONNECT_CLIENT_ID`) and
  configure the production webhook secret. Stripe reviews platform applications; start now so
  approval isn't the pilot's blocker. Decide the platform-fee posture as part of H-20260724-public-founding-shop-price (recommend:
  **no platform fee at launch** — "the shop keeps its own Stripe account and its own money" is a
  trust argument against FareHarbor-style 6%-of-volume platforms).
- **AWS SES:** request SES production access, verify `ses.dive.day`'s DKIM records, place the
  `diveday-ses-sender` credentials from the credentials secret (`cdk deploy` mints them now — see
  [manual-actions.md](../engineering/manual-actions.md)), and set `SES_FROM_EMAIL` on a real
  shop-facing identity (e.g.
  `bookings@…`). Write the two-paragraph consent/copy policy H-20260724-channel-sends-booking-waiver asks for (transactional-only
  today; reminders are courtesy; no marketing sends without explicit opt-in). See
  [docs/engineering/ses-email-runbook.md](../engineering/ses-email-runbook.md).
- **AWS SNS:** complete US carrier SMS-sending compliance registration (days-to-weeks — start
  early), and name the `CRON_SECRET`/`SNS_AWS_*` owner. Note: once SNS is configured, remove the
  `SNS_` prefix bypass in `scripts/check-env.mjs`.

### 0.3 Field validation (V-01, V-02, V-04 rehearsal)

- **V-02 is the single most important pre-pilot task.** The offline manifest is differentiator #2
  and it is unproven. Get on a boat — a friendly local charter or the first design-partner
  candidate — and run the full script in
  [human-decisions/](human-decisions/README.md#human-verification-queue): glare, wet hands,
  airplane-mode reload, multi-checkpoint roll call, conflict reconciliation, print fallback.
  Record everything. **The no-signal roll-call claim may run before V-02 passes**
  ([H-20260802-may-public-pages-say](human-decisions/README.md#decision-register), 2026-10-06; until then this line held it back):
  it is shipped and the demo shows it, the [claims policy](marketing.md#claims-policy-hard-rules)
  sets its wording, and no page says the roll call has been tested on a boat until V-02 records
  that it was. If V-02 fails, the claim comes off every page.
- V-01 (browser pass) and a V-04 dry run (seed a fictional but realistic week and rehearse
  check-in → prep → roll call end-to-end yourself) are the cheap rehearsals that make the first
  real pilot day boring.

### 0.4 Commercial decisions (H-20260724-public-founding-shop-price, H-20260724-one-person-per-email)

- **Pricing: recommend the meet-the-market posture and close H-20260724-public-founding-shop-price.** Land on **$99 flat per
  location / month, everything included, no setup fee, no per-seat math, no platform fee, cancel
  anytime with the export button** — exactly where `src/lib/public-site/marketing.ts` already sits, now made
  official. Rationale is already argued in
  [competitive-analysis.md](archive/assessments/competitive-analysis.md#pricing-posture): DiveAdmin tops
  out at $119, DiveShop360 starts at ~$149–199 *plus* $1,000–3,000 setup, and "no add-ons, no
  lock-in" only works as a headline if the number is unsurprising. Add a founding-shop sweetener
  that costs nothing now: **price locked for two years for the founding cohort.** Define the
  support promise as part of the same decision (recommend: founder-direct support, same-day
  response, for the founding cohort — it's honest, differentiating, and matches a capped cohort).
  **H-20260802-what-game-is-this (2026-08-02) confirms this pricing posture is deliberately lifestyle-scale, not
  venture-scale, and drops the explicit same-day SLA from the support promise** — see
  [vision.md](vision.md#what-kind-of-business-this-is) and
  [human-decisions/](human-decisions/README.md#decision-register). **Amended 2026-08-05 (Aaron
  Buxbaum):** the founder-direct support promise itself is retired, not just the SLA — support is
  now a plain `support@dive.day` inbox with no personal-response commitment, and a trial's own
  upgrade path (3-week duration, soft expiry, `onboarding@dive.day`) is decided the same day — see
  [human-decisions/](human-decisions/README.md#decision-register)'s H-20260724-public-founding-shop-price amendment.
- **H-20260724-one-person-per-email (email-identity reuse) needs a ruling before a real shop's data is live.** The
  domain-expert review flagged silent person-reuse on shared inboxes as unsafe; decide the
  safeguard (the light "is this you?" confirmation is the smallest honest fix) or explicitly
  accept the risk in writing. This is exactly the kind of thing a pilot shop will hit with a
  parent-and-teenager booking.

**Phase 0 exit:** H-20260730-jurisdiction-waiver-text-medical, H-20260730-evidence-retention-period-deletion, H-20260724-current-typed-name-explicit, H-20260724-vercel-selected-web-hosting, H-20260724-payment-deposit-cancellation-refund (credentials + fee posture), H-20260724-channel-sends-booking-waiver (sender + consent), H-20260724-public-founding-shop-price, and
H-20260724-one-person-per-email rows read Chosen/Implemented; V-01 recorded; V-02 recorded with sign-off (or a written
decision to pilot with print-backup-only and no offline claims).

## Phase 1 — design partners (Sept–Oct 2026)

Two to three shops, free, high-touch. The goal is not revenue; it is (a) proof the product runs a
real dive day, (b) the reference story Phase 2 sells with, and (c) the punch list only real
operations surface.

### Who to recruit — three deliberate profiles

1. **A boat-charter-heavy shop** (daily two-tank trips) — stresses manifests, roll call, prep, and
   the Today queue. This is where the safety spine either earns its keep or gets found out.
2. **A course-heavy shop** (steady Open Water pipeline) — stresses the course catalog, sessions,
   instructor staffing, and waiver/medical flow on students.
3. **An EVE or DiveShop360 defector** — stresses the importer and migration guides on real
   incumbent exports, and becomes the "Switching from EVE" case study. The EVE pool is the
   [freshest switching pool in the market](archive/assessments/competitive-strategy.md#diveshop360--the-pe-owned-pos-incumbent)
   — these shops must migrate somewhere regardless.

### Where to find them, concretely

- **Warm/local first:** shops the founder already dives with; every certified diver knows three
  shop owners. A pilot needs trust more than reach.
- **ScubaBoard** — the "dive shop software" threads (the same ones our competitive research mined
  for EVE complaints) are literally shop owners describing their pain; respond to named problems,
  don't broadcast.
- **Facebook dive-industry groups** — shop-owner and dive-professional groups (e.g. the various
  "Dive Shop Owners" / "Scuba Instructors" groups) are where this demographic actually talks shop.
- **Scubanomics / Business of Diving Institute** (Darcy Kieran's newsletter and LinkedIn
  community) — the one publication squarely aimed at dive-shop economics; a guest piece reaches
  exactly the buyer. **Correction 2026-08-12:** the *sponsorship* half of this is not purchasable —
  it sells no advertising at all (no rate card, no sponsorship page, no published subscriber count),
  and its scale is small (635 Medium followers; 827 lifetime podcast plays). Treat it as a
  relationship and an earned-media contact. The buyable trade book aimed at this reader is **Scuba
  Diving Industry Magazine**, printed and mailed to every US dive retailer, whose
  retailer-to-retailer podcast books guests for free — see
  [paid-acquisition-assessment.md](archive/assessments/paid-acquisition-assessment.md).
- **Local directories as a call list:** the PADI and SSI shop locators for the chosen launch
  region give a complete, public list of every shop to visit in person. In-person beats email for
  a 0-reputation product; bring a phone, run the demo shop from the dock.

### The offer (write it down, say it the same way every time)

Free through the pilot, founder-run concierge migration (they send exports; we import — never
log into their incumbent system, per the
[legal guardrail](archive/assessments/competitive-strategy.md#the-portability-wedge)), weekly 30-minute
call, a shared WhatsApp/SMS thread with the founder, and the founding-shop price + two-year lock
when the pilot converts. In exchange: they run real days on it, they let us watch, and (if it
goes well) a named quote/case study.

### How the pilot runs

- Week 0: concierge import (this is also the importer's real-data test), staff accounts, one
  training session with front desk + a captain; run V-04's rehearsal checklist against their real
  upcoming week.
- Weeks 1–4: they run real trips. The founder is present (physically if local) for the first boat
  day — that day is also V-02 evidence if not already recorded. Track the
  [metrics](#metrics--the-scoreboard) weekly; triage the punch list into the roadmap.
- The one rule: **never let a pilot shop discover a safety gap silently.** Any manifest/readiness
  defect found in the field is a stop-the-line fix per AGENTS.md safety-critical rules.

**Phase 1 exit (the [vision success signal](vision.md#success-signal), operationalized):** at
least one shop runs its complete dive days — bookings through roll call — in DiveDay unprompted
for two consecutive weeks; at least one diver-side compliment on the booking/ready flow; zero
open safety-severity defects; a written case study draft with the shop's numbers.

## Phase 2 — founding shops (Oct 2026 → DEMA)

Convert the pilot into a capped paid cohort. Cap it deliberately — **25 shops** — because scarcity
is honest ("founding cohort" means something when it's actually bounded) and support capacity is
finite (a plain `support@dive.day` inbox, not a founder-direct promise as of 2026-08-05 — see
[human-decisions/](human-decisions/README.md#decision-register)).

- **Turn on the switching funnel.** The `/switching` guides are live SEO surfaces; now feed them:
  the EVE case study as a linked story, pointed at the guides — the documented Jane/anti-Mindbody
  pattern. Track guide → trial conversion via the existing analytics seam. **The paid-search half of
  this line was narrowed 2026-08-12** by
  [paid-acquisition-assessment.md](archive/assessments/paid-acquisition-assessment.md): the pattern is right
  and the queries are not — `diveshop360 alternative` returns no Google autocomplete suggestions at
  all, and the EVE switching terms return none *and* collide with anime and EVE Online. The guides
  earn their keep organically (`dive.day/switching` already ranks #2 for "how to export data from
  EVE" with no backlinks) and as sales collateral, not as an ad target. Read that assessment before
  budgeting any advertising: its verdict is $0 until a design partner is live, then a $120/month cap
  on one search campaign that will structurally underspend.
- **Direct outreach to the EVE pool:** the migration is forced; the pitch is concierge import +
  the honesty table + "leave anytime" export. Ten personal emails a week from the founder to
  shops in the launch region beats any campaign at this scale.
- **Ship the remaining wedge before shouting about openness** (per the standing rule: no pledge
  pages before the button works): scheduled backup export to shop-owned storage, then the read
  API + webhooks (ADR first) — both already sequenced in [roadmap.md](features/roadmap.md). "Openness"
  marketing stays scoped to what's live: export, importer, guides.
- **Plant the review-site flags now:** claim/create the Capterra listing (DiveAdmin's sits at 0
  reviews — the first product in this niche with even five real reviews wins the comparison page
  by default) and ask each happy founding shop for one review at their day-30 check-in.
- **Referral loop is already built:** the post-trip recap's bring-a-buddy nudge markets to divers;
  add a shop-to-shop founding referral (a free month both sides) — dive shop owners all know each
  other regionally.

**Phase 2 exit:** 10–25 paying shops, ≥90% month-1 logo retention, one published case study, and
support load per shop measured and sustainable (else the cap holds until it is).

## Phase 3 — public launch (November 2026 onward)

- **DEMA Show (the industry's annual November trade show)** is the natural coming-out moment:
  the entire buyer demographic in one hall, right in the off-season switching window. Decide by
  early September (booth economics vs. walking the floor with scheduled meetings — for a
  one-founder company, pre-booked meetings + an evening event for founding shops likely beats a
  booth). Join DEMA as a member regardless for the retailer research and legitimacy.
- **Seasonality is the strategy, not a footnote:** northern-hemisphere shops will not switch
  systems mid-peak-season. The Oct–Mar off-season is when a Florida/Caribbean-adjacent shop
  retools — which is exactly when Phases 2–3 land. Expansion outreach re-intensifies each fall.
- **Dive-media PR, in order of fit:** Divernet (already covered the EVE acquisition — the
  "what happens to EVE users now" angle is theirs), DeeperBlue.com, Scuba Diving magazine's gear
  and industry coverage, X-Ray Mag, and Scubanomics for the business-of-diving angle. The story
  is not "new software"; it is "the safety-first dive-ops system that lets you leave" — the
  roll-call-on-a-wet-phone demo is the visual.
- **Open the funnel fully:** self-serve trial (built, then shut on 2026-09-25 so every shop is set up
  by hand — reopening it is removing one key check, [ADR 20260925-shops-are-set-up-by-hand](../architecture/decisions/20260925-shops-are-set-up-by-hand.md)),
  pricing public and final, founding cohort closes, standard price honors the meet-the-market
  posture.
- **What we still don't do** (repeating [what NOT to do](archive/assessments/competitive-strategy.md#what-not-to-do)
  because launch pressure will test it): no POS fight, no PADI-sync promises, no price war with a
  three-person studio, no openness claims ahead of shipped artifacts.

## Who needs to be talked to — stakeholder register

Each row has a per-discipline playbook — who exactly, how to find them, the briefing packet to
bring, and the question list — in [stakeholders/](stakeholders/README.md). This table stays the
when/why snapshot; the playbooks carry the prep.

| Who | Why | When | Owner gate |
| --- | --- | --- | --- |
| Recreational-liability attorney (scuba experience, launch jurisdiction) | Waiver/medical/retention/e-sign sufficiency | Phase 0, first call this week — longest lead | H-20260730-jurisdiction-waiver-text-medical, H-20260730-evidence-retention-period-deletion, H-20260724-current-typed-name-explicit, V-03 |
| Dive-industry insurance broker (e.g. the agency-endorsed brokers; DAN risk-mitigation as referrer) | "Does DiveDay satisfy underwriting?" answer for shops | Phase 0 | Sales asset |
| Stripe (Connect platform review) | Live platform application + webhooks | Phase 0, submit immediately | H-20260724-payment-deposit-cancellation-refund |
| AWS SNS (SMS carrier compliance registration) | Legal SMS sending in the US | Phase 0, submit immediately | H-20260724-channel-sends-booking-waiver |
| Dive operations lead + a friendly charter captain | V-02 field test on a real boat | Phase 0/first pilot boat day | V-02, H-20260724-product-now-uses-explicit, H-20260724-initial-gear-policy-sizing, H-20260730-nitrox-fill-station-procedure |
| 2–3 design-partner shop owners (profiles above) | Pilot | Recruit now, run Phase 1 | V-04 |
| Pilot shops' front-desk staff and captains | The actual daily users; training + feedback | Phase 1 week 0 | — |
| DEMA (membership, show logistics) | November presence + retailer data | Decide by early Sept | Phase 3 |
| Darcy Kieran / Scubanomics; dive-media editors (Divernet, DeeperBlue) | The two channels that reach shop owners | Phase 2–3, warm up early with useful content, not pitches | Phase 3 |
| Founding-shop references | Reviews (Capterra), case studies, referrals | Phase 2, day-30 check-ins | Phase 2 exit |

## Metrics — the scoreboard

North star: **dive days run end-to-end in DiveDay per week** (a day counts when the trip had
bookings, readiness cleared divers, and a roll-call checkpoint was recorded). Everything else
serves it. Computed nightly and mailed to the founder each Monday with the activation stalls below
([ADR 20261007-founder-metrics](../architecture/decisions/20261007-founder-metrics.md)).

- **Activation (per shop):** time from signup → first real trip scheduled → first public booking
  → first pre-arrival signed waiver → first roll call. Concierge target: first real booking
  within 7 days of import.
- **Retention:** weekly active shop-days; month-1 and month-3 logo retention (≥90% / ≥80%
  targets for the founding cohort). Retention over feature count, per the vision.
- **Funnel:** `/switching` guide visits → trial shops created → pilot/founding conversions
  (instrumented via the existing `src/lib/platform/analytics.ts` seam).
- **Quality:** open safety-severity defects (must be zero to exit any phase); support hours per
  shop per week (caps the cohort).

## Risks and pre-decided responses

- **V-02 fails on the boat** → pilot proceeds with live manifest + print backup; the no-signal
  roll-call claim comes off every surface ([H-20260802-may-public-pages-say](human-decisions/README.md#decision-register)); fix and
  re-test before Phase 2.
- **Legal review demands a specialist e-signature provider (H-20260724-current-typed-name-explicit)** → the `SignatureProvider`
  seam exists for exactly this; it becomes the one Phase-0 engineering task. Budget it, don't
  debate it.
- **Support load exceeds one founder** → the 25-shop cap holds; raising it is a deliberate
  decision, not drift.
- **DiveAdmin copies the messaging within months** (expected, per the competitive doc) → the
  moat is shipped artifacts and the founding cohort's stories, not copy; keep moving the proof.
- **A pilot shop churns loudly** → the export button is the answer working as designed: they
  leave with everything, and we say so publicly. The wedge is only credible if departures are
  graceful.
- **Seasonal mistiming** (slipping Phase 1 past October) → pilots move to year-round markets
  (Florida/Caribbean) rather than waiting for spring.

## The next 30 days, in order

1. Book the attorney (H-20260730-jurisdiction-waiver-text-medical, H-20260730-evidence-retention-period-deletion, H-20260724-current-typed-name-explicit) and submit Stripe Connect + AWS SNS SMS-compliance applications — the three
   long-lead clocks start today. Take the corporate-footing question (H-20260724-corporate-footing-diveday-operate) and DiveDay's own
   E&O/cyber quotes (H-20260730-diveday-itself-carry-technology) into the same week: the entity name goes on everything else. Playbooks:
   [stakeholders/](stakeholders/README.md).
2. Name the ops owner, enable and **rehearse** a Neon backup restore (H-20260724-vercel-selected-web-hosting).
3. Verify the SES production sender and write the H-20260724-channel-sends-booking-waiver consent policy.
4. Close H-20260724-public-founding-shop-price at $99/location/month with the two-year founding lock and the support promise
   (`support@dive.day`, no founder-direct or response-time guarantee as of 2026-08-05); close
   H-20260724-one-person-per-email with the "is this you?" safeguard or a written acceptance.
5. Run V-01 and the V-04 rehearsal on the demo shop; script the V-02 boat day.
6. Draft the [design-partner one-pager](stakeholders/design-partner-one-pager.md) (the offer
   above) and open conversations with five shops across the three profiles; get one boat day
   scheduled — it doubles as V-02.
7. Decide DEMA posture (meetings vs. booth) and join DEMA.

## Review cadence

Revisit at each phase boundary, whenever a gate row in
[human-decisions/](human-decisions/README.md) changes state, and immediately if either named rival
ships a direct response (per the re-check rule in
[competitive-strategy.md](archive/assessments/competitive-strategy.md#implications-for-the-queue)).
