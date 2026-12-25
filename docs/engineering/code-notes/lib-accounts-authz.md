# `src/lib/accounts/authz.ts`: why each row of the permission table holds its roles

`PERMISSIONS` names who may do what; `authz.matrix.test.ts` pins every row's roles literally, so a change to who may do what is a change to that test. Each section here is the reasoning for a row (or a group of rows). Read it before you change the row; delete it when the row goes.

## The owner/manager rows

Money, legal templates, roster deletion and shop-wide configuration are not every staff member's job (H-20260724-staff-role-reach, ADR 20260724-role-authorization). The UI hides a control its permission refuses.

- `exportShopData`, `importShopData`, `viewShopReports`: the accountable roles; the export carries contacts and complete medical answers, the importer is gated like the export, and revenue is owner-grade.
- `managePaymentSettings`: connect or disconnect Stripe, set the rental catalog and its prices. `manageMessagingSettings`: the WhatsApp credential sends as the business. `manageStaffAccounts`: grants logins and role authority.
- `readCrewAwayNote`: why a crew member is away can be personal. Its own row so nothing widens it by accident; `authz.test.ts` pins every exporter as a reader.
- `viewShopActivity`: the activity log names staff person by person.
- `exportDisputeSheet`: an attendance record leaving the shop on a money argument, so like `refund`. It carries no medical answer at any role.
- `refund`: money leaving the shop's account. `manageOrders`: raising an invoice or voiding an open one, for owner, manager and the front desk, who takes the shop's money all day; re-sending one stays open to any staff. Voiding a paid counter order takes money off Reports, so it is `refund`. `quoteCharter`: pricing; any staff may answer a charter request in words.
- `manageWaiverTemplates`: the legal instrument itself. `manageShopSettings`: every settings card changes something shop-wide and lasting; personal pages like `/me/calendar` are not under it.
- `manageBoats`, `manageTripTags`, `manageSafetyChecklist`: each register carries its own row (glossary "Register and setting"), today the same roles as settings.
- `editDiveSites`: a site's gates decide who may buy a seat (`trip-admission.ts`).
- `deleteDiver` (frees their email) and `mergeDiver` (moves history).
- `readMedicalAnswers`: the whole questionnaire; others see the flagged prompts. `retireMedicalRefusal`: lifts nothing by itself, the diver stays blocked until a new release is signed and cleared.
- `readPrivateRecapPulse`: the recap form promises the reader set (`recap.pulseAudience`); `authz.test.ts` pins it against that sentence in both locales.
- `replyToReviews`: the shop's own voice; moderation stays open to all staff.
- `readEveryIncidentReport`: others read only their own.
- `editCourseTemplates`: scheduling a session stays `configureTrips`.

## The owner-only rows

- `manageBilling`: what the shop pays DiveDay is the business's vendor contract.
- `backfillIntegrations`: posts into possibly closed books and cannot be recalled.
- `erasePersonalData`: stricter than `deleteDiver`, since erasure is one-way and reduces what the shop can prove about a release.
- `exportIncidentRecord`: tighter than the shop export; it assembles the evidentiary record to hand outside the shop and stamps who generated it. The manifest stays open to crew.

## The every-staff rows

Every one includes the front desk, which records these same facts at the counter. `CREWING_ROLES` is the list without it, for putting a person on a departure.

- `addDiver`: a captain included, since the dock may meet a walk-up. A row so a role can be taken off it in one place.
- `readDiverMedicalForm`: the roles that may record the answer (`isLiveStaff`); every open is on the trail, and it narrows if recording narrows.
- `readShopAnswers`: answers to the shop's own questions; holds only while health questions stay on the standard questionnaire. Never the roster, manifest, dispute sheet or another bearer page.
- `printMedicalAlerts`: the packet with its medical alerts. `canPerson` re-reads live roles without the request cache for it (and for the export, import and reports rows) before disclosing anything.

## The other rows

- `callDayBlowout`: owner, manager or captain (ADR 20261009-day-weather-call); a single blow-out stays open.
- `overrideCertBlock`: seat someone in the water past a missing card, the roles that set a trip's gate (ADR 20261007-participant-types). The boarding gate still asks for the card.
- `certifyStudent`: certify a student from a course session's roster, which writes a verified card (H-20261225-void-and-certify-roles). Sighting a card a diver holds stays open to any staff.
- `overrideGearRequest`: overwrite a diver's stated rental fit, an in-water judgement call (ADR 20260724-gear-fit-fallback). Any staff may still substitute and flag for fitting.

- `grantTripCredit`: credit is the shop's money, so the accountable roles.
- `followEveryCoursePulse`, `followTaughtCoursePulse`: owners and managers open any course departure's preparation summary and release anyone's follow-up; an instructor, only on a departure they teach. `followup-store.ts` reads both rows inside its write.
- `recordDrysuitExperience`: the people who lead dives and would have watched one; `clearAnyDrysuitExperience` lets an owner or manager clear a note that is not theirs (the recorder may clear their own).
- `decideIncidentRecord`: discarding a draft and holding a report take it off the ordinary path, so the owner alone.
- `subscribeShopCalendar`: the whole-shop feed is a rolling export of the operation. Every staff role may subscribe to their own assignments. Losing the row revokes the live feed.
- `demoMagicSignIn`: in a demo shop, only the owner's account signs in by link.
- `seeWholeToday`: every other role sees the Today rows its kind's audience names (`KIND_AUDIENCE`).

## Who is told

`AUDIENCES` names who gets a message unless they say otherwise: `seatSold` and `afterHoursPing` to owners and managers, `weeklyDigest` to owners. Nothing in it opens a door. `SHOP_OWNER` is the role a shop may never be left without.

## What the lint rule reads

`roleRules` refuses `owner`, `manager` and `desk` tested under any name. The other role names are also jobs on a departure and kinds of booking, so it refuses those only beside the asker's roles (`role`, `roles`, `…user.roles`, `actorRoles`) or inside a literal list asked about them. It cannot see a role list held in a named constant, passed to a function, or written in a query.

## readMedicalClearanceDocument

**Open the physician's evaluation a shop stored against a medical
clearance** — the most sensitive file the product holds.

Owner or manager, and deliberately *not* the staff who may **record** one.
Those are two different acts. Recording is counter work: a diver arrives
with a letter, and whoever is behind the desk types the date and attaches
the paper. Reading it back has no operational use at all — a divemaster at
the rail needs to know the diver is cleared, and readiness already answers
that. What the cardiologist actually wrote is nobody's business on the boat.

**Why not owner-only, given that.** Not for convenience: needing two people
in the room for the rarest and most sensitive read would be a feature. The
reason is `exportShopData`, which is owner-or-manager and hands
over *every diver's contact details plus their complete signed medical
answers*, in bulk, in one click. Gating one physician's letter tighter than
the bulk export of the questionnaires underneath it moves the door without
moving the wall. It runs the other way too: a trip roster already shows any
staff member which medical prompts flagged (`RosterSection`), so
owner-or-manager here is *stricter* than the surface around it, not looser.

**What makes it safe is the trail, not the role list.** Every open is
recorded on the diver's own record (`recordDiverActivity`, in the route), so
a shop can see who read a diver's file and when. Without that, the role
boundary alone would be a promise nobody can check.

## configureTrips

Create, edit, or set a trip's admission requirements — defining what the dive
*is* and who it admits. Opens to instructors as well, since course sessions
and their admission rules are instructor-owned, but stays closed to captains,
crew, and divemasters, who operate the trips owners/managers set up.

**Not the crew, and not cancelling a single departure for weather.** H-20260724-staff-role-reach's
own record says so — a `dive-domain-expert` review on 2026-07-24 narrowed
this gate to trip *definition* (details, requirements, whole-series
operations, creation, reinstate) and left the day-of operating actions the
glossary assigns to crew open: predicted conditions, day-of crew assignment
for manifest accuracy, and one departure's weather cancellation.

This sentence said "requirements/crew" anyway, for thirteen months, while
`updateTripCrewAction` gated nobody. The roster in `actions.authz.test.ts`
then wrote down *this sentence's* answer rather than the code's, and nothing
could notice, because it compared action names and never read a gate. Confirmed with Aaron on
2026-08-22 before correcting it: a captain
swapping a divemaster at the dock does not wait for an owner, and Today's
board offers the same one-tap assign. That roster is now
`actions.authz.gates.test.ts`: it signs in as every seeded staffer, runs each
action, and compares who got in with each action's written rule over their
live roles, so this docstring cannot drift away from the code in silence again. Beside it,
`actions.authz.test.ts` files each export under the rule its declaration names
(`declarationOf` in `src/features/platform/server-action.ts`: `gate: tripConfigGate`, or
`gate: "staff"` with an `asks:` or `weighs:` gate from `trips/[id]/trip-config.ts`), and the
`actionGates` lint rule keeps role predicates and hand-written `not-authorized` landings out
of every action file under `src/app/shop/[shopSlug]/` and `src/app/actions/`, whose rules `action-gates.test.ts` lists, so a rule can only be one the declaration shows.
