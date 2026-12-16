# `src/lib/accounts/authz.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## canReadMedicalClearanceDocument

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
reason is {@link canExportShopData}, which is owner-or-manager and hands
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

## canConfigureTrips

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
`tripActionGates` lint rule keeps role predicates and hand-written `not-authorized` landings out
of those action files, so a rule can only be one the declaration shows.
