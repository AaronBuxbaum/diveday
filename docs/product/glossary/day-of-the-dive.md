# Day of the dive

- **Roll-call conflict** — opposing statements about the same person's checkpoint that were made
  without observing one another. Compatible statements combine automatically. A conflict keeps the
  count open until crew explicitly reconcile the statements they can see. When older evidence cannot
  establish what was observed, its ordering is unknown rather than assumed from a device's clock.
- **Roll-call reconciliation** — the crew's deliberate resolution of the conflicting statements
  shown for one person's checkpoint. It names the evidence being resolved; another unobserved
  statement can still reopen the count. An ordinary correction of an observed mark remains an
  ordinary correction.
- **Dive not made** — one crew member's record that a planned dive did not happen, said from
  Wrapped up once the boat has left the dock, only while nobody has begun that dive's count and
  nobody has logged it (issue #4681). It belongs to the meeting day it was said on, as roll call
  does: on a departure that meets on several days, day one's dive 2 is not day two's. It closes
  that dive's roll-call item for that day on Wrapped up, and that dive's after-dive count on Today
  (issue #4809), and shows in What happened as Not made with who and when (and the day, when that
  was another). A count or a log of the dive outranks it. It is never a count or a completed dive,
  and nothing that decides an uncounted person, a missing diver, or someone not recorded back
  reads it. An undo appends a second word; both stay on the departure's trail
  (`src/db/trips/dive-not-made.ts`).

- **Blow-out** — the captain's call that weather or sea state makes a departure un-runnable: the
  trip is cancelled by the shop, not the diver. Distinct from a **conditions hold** (below), which
  is reversible and keeps bookings live. In DiveDay a blow-out is called per departure, or for
  several departures of one day at once (the day weather call, ADR
  [20261009-day-weather-call](../../architecture/decisions/20261009-day-weather-call.md), which never
  offers a diver a departure the same call cancels), and triggers the cancellation cascade: every
  booked diver gets one message with the cancellation, their money story, and rebooking options
  filtered to departures they qualify for, and staff work the cascade record until nobody is left
  unresolved (ADR [20260804-blowout-cascade](../../architecture/decisions/20260804-blowout-cascade.md)). A blow-out
  refunds each seat's card capture by itself as of 2026-08-13 (ADR
  [20260813-shop-cancellation-refunds-itself](../../architecture/decisions/20260813-shop-cancellation-refunds-itself.md));
  a counter payment, a disconnected account, or a Stripe refusal still leaves the refund to staff.
  Only a caller with the refund right (owner or manager) sends the card refunds as it runs; anyone
  else who calls it off leaves them queued for one of those two to release
  ([H-20261013-call-off-queues-refunds](../human-decisions/H-20261013-call-off-queues-refunds.md)).
  A departure **underway** (past its start time, or with anybody recorded at roll call) cannot be
  blown out, and the day call is for owners, managers and captains only.
  **It cancels the *trip* and leaves every booking active**, and every reader downstream has to expect that
  shape: `bookings.status` says nothing about a blow-out, so a surface asking "was this seat
  cancelled" gets `false` for all twelve people who drove to the dock and were sent home. The
  diver's own thread therefore says the departure was cancelled on its own authority, the **dive
  day** count excludes the date, and there is no **after-state** for a day that never happened.
  **The same cascade cancels a run.** A repeating trip's "Cancel every upcoming date" sends each of
  those dates through it (`trip_blowouts.cause` = `run_ended`), so the record, the refunds and the
  one message per diver are the blow-out's, and the message says the shop stopped running the trip
  rather than blaming the weather. Staff see that record as **Canceled with its run**, never as a
  weather call. A date blown out, reinstated and then cancelled with its run takes the newer cause,
  and is still refused while it is underway.
- **Logbook suggestion** — the "Logbook" line on a diver's Bring list (`/ready`, the booking email
  and the printed pass), set by the shop's `packing_logbook` flag beside its packing list in
  Settings, never typed as a line of `packing_list`. It reads in the diver's language and is left
  off only for a try-dive (intro course) student with no certification card, who has no dives to
  log; a student on a course that logs training dives keeps it (`packsLogbook`, issue #2795). A
  suggestion, never a gate. A shop's typed "Logbook" line moved into the flag by a one-time
  migration.
- **Conditions hold** — a reversible crew call while weather or sea state is uncertain. Existing
  bookings remain valid, new bookings pause, and booked divers are notified. It is not a
  cancellation and never implies a refund.
- **Arrival card** — the place-to-go projection for one departure: meeting label and address,
  optional shop-authored landmark guidance, a map hand-off, public support contacts, and the
  departure time. The panel on the public trip page is public and non-sensitive. The **download**
  is not: it is the booked diver's own card, released only against their `/ready` capability. It
  contains no waiver, readiness or medical state, no credential, and no booking id.
  ADR [20260901-dive-arrival-arc](../../architecture/decisions/20260901-dive-arrival-arc.md).
- **Day sheet** — what a booked diver's `/ready` link prints before the dive, and the only thing
  it prints: the arrival card's facts on one sheet of paper, with the day's date and zone, the
  dock call (or the hotel pickup's time, never the hotel), the planned sites, the packing lists
  and the shop's number, stamped "as of" the minute the page read the booking. Like the download
  it carries no readiness, waiver, medical or money state, no name, no booking id and no link,
  and it says the paperwork is checked at arrival: it is never a boarding pass (issue #2745).
- **Departure sheet** — what the public trip page, framed or not, prints, and the only thing it
  prints: the departure as a diver reads it before buying (date with year and zone, price, full,
  sailed, hold or head-count state, the requirement, the day's dives and species, conditions,
  cancellation window, the shop's number) with its public address in the fold. Never the
  meeting point, a booking, a wait-list or handoff state, or a link; a page opened by one of
  those links prints with no margin (issue #2745). The public course page and the schedule
  (storefront or framed) print their own sheet on the same terms: the course with every date,
  seat count and answered question, the schedule with each listed departure's date, year and
  zone and whatever narrowed the list.
- **Change ledger** — the chronological, diver-visible record of material meeting-point,
  conditions and site changes (a site change, `site_change`, is the day's run of sites as the
  diver reads it, by public name, written in the transaction that changed the dives; issue
  #3060). Each event stores before/after public-safe snapshots, a broad source
  (`shop` or `crew`), and a timestamp; it never names a staffer or carries private operational
  notes. Re-saving the same facts is not a new event. The public trip page shows a visitor it
  cannot tell has booked only the changes from the 24 hours before departure; `/ready` keeps them
  all (issue #4389).
- **Day-of help request** — one controlled, non-medical request a diver can make from `/ready`
  (`carry gear`, `first-timer orientation`, or `find my group`). It is scoped to one booking,
  expires from active Today work when the trip ends, and moves through `requested`,
  `acknowledged`, and `handled`. `Acknowledged` records the crew member who agreed after the desk
  spoke with them; a helper who leaves the crew, loses every staff role or is deleted sends the
  request back to `requested`. `Handled` preserves that helper, even after they leave the crew, and
  can be undone while the departure is live and the booking stands: back to the assigned state
  while the helper still serves the departure, otherwise back to `requested` with no helper. The
  diver's page names the helper only while the request is `acknowledged`.
  Staff actions apply only to the displayed request revision; replacing the request or changing
  its handoff invalidates older assignment, completion and undo forms.
  It is not a social feed, medical record, or free-text inbox.
- **Staff note** — shop-private operational context written for the next person on the team. A
  note has one general kind for now and attaches either to a **diver** (shared across that diver's
  record and the live boat manifest) or to one **booking** (departure-specific desk context). It is
  displayed with its author and timestamp, is exported with the shop's records, and is never
  evidence: readiness, trip admission, capacity, boarding, and roll-call completion do not read it.
  New note kinds must name their audience and retention before they are added; free text is not a
  license to put medical or boarding decisions into an unaudited gate.
  ADR [20260815-shared-diver-notes](../../architecture/decisions/20260815-shared-diver-notes.md).
- **Saved trip-prep copy** — a read-only snapshot of where to go and when, kept in a diver's own
  browser for a marina with no signal. The server builds it from one verified booking, choosing
  each field by name (`src/app/(token)/ready/[token]/offline/`); it is not the `/ready/<token>` page and
  holds no token, link, form or script. The one service-worker script, registered a second time
  from `/ready/` with that scope (`src/lib/boarding/ready-offline.ts`), fetches it each time the page is
  kept; the staff registration at `/` never keeps one. One copy under a key that names no token
  (saving one deletes any other; the copy answers a path only by its hash), network-first (served
  only when `fetch` fails, with a policy that allows no script or request), and kept only until the
  day after the boat is due back (two weeks at most). A cancelled seat, a departure called off or
  an expired link gets no snapshot and clears it. The snapshot says when the server built it. That
  server time calibrates a stable device-clock offset for expiry. If the phone clock is detected
  moving backward, a warning replaces it; if clock history is unreadable, it is shown with a
  verification warning. An unobserved forward clock jump can expire a copy early because it cannot
  be separated from elapsed time offline. An offline copy is a snapshot, never live readiness.
  Rules in `src/worker/ready-page-cache.ts`.
- **Dock rider** — a non-diving passenger a captain adds from Roll call while the boat is still
  at the dock (no stage recorded, or **boarding**): a name, an optional phone, an emergency
  contact, an optional date of birth (so a minor shows the minor badge at once), and whether they
  ride along or snorkel. It is a seat like any other, sold through the one seating path
  (`seatDiver` → `createBooking`), so the certificate ceiling and the hull's capacity refuse it
  exactly as they refuse a seat sold at the desk; it counts in the head count and roll call at once
  and writes the `rider_added_at_dock` activity line. **A seat is not boarding**: the rider still
  owes the release and medical statement (and payment, where the shop asks for it and names no
  rider price), the notice says so and hands over the release link, and the dock gate refuses
  **Boarded** until they are ready. There is no offline path: at a dock with no signal the rider
  goes on the paper manifest. Never onto a course session, a canceled or sailed departure, or beside
  somebody of the same name already aboard (`src/features/boarding/dock-rider.ts`).
- **Departure note** — one short operational message ("Marina lot closed, park at the Elks") sent
  once to every held seat on a departure by that diver's usual channel: email when they have an
  address, otherwise the shop's WhatsApp or SMS. Transactional, so it is held to that: at most
  200 characters on one line, no link of any kind except the diver's own `/ready` link DiveDay
  adds, at most three per departure, and never to a canceled or sailed departure. A multi-day
  course has sailed once its last day has, so the desk can reach students between days, and the
  note names the day still to come rather than day one (H-20261025-departure-note-limits, #2393). Sent as a
  **held send** with the same eight-second Undo every held send has; the checks run at the hold
  and again when it drains. Recorded in `departure_notes` and on the activity trail
  (`src/lib/trips/departure-notes.ts`, `src/db/trips/departure-notes.ts`).
- **Lost item** — something the crew found aboard after a departure, written down under Wrapped
  up's More ("Blue mask, seat 4"), optionally tied to the seat it was found at, and so to that
  diver. One tap tells the diver by their usual channel, once. It is **open** until it goes home
  (**returned**) or the shop gives up on it (**discarded**); open items across every departure
  are listed at Lost and found. Resolved items are pruned after 90 days, and an erasure deletes
  the diver's items outright (`src/features/day/lost-items/store.ts`). Roll call's "Left aboard" form opens
  at Heading in, Home, or once the departure is Back (`leftAboardOpen`; see **At sea**,
  [operations.md](operations.md)). Open items show in three more places (fifth loop, item 7): a
  Today row in The desk group ("2 things waiting to go home"), counting every open item tied to a
  diver and any unclaimed one from the last 30 days; and a found-item line on that diver's
  check-in row and under their record's header, so it goes home on the visit it can be handed
  over.
- **Dock line** — the one sentence under a consented first-timer's "First dive with us" on the
  arrivals roster ("First time with us" under a snorkeler or a rider, whose seat is not a dive, and
  a no-show or a non-diving seat never counts as a prior dive; `src/db/day/welcome-cues.ts`): the first name to greet and the level they hold ("Say hello to Priya: Open
  Water."). It names a level only when a card at that level is **verified** (`verifiedLevel` on
  `listCertificationSummaries`, `src/db/certifications/self-declared-cards.ts`); any card nobody has verified,
  whether the diver typed it or a staffer did, is what the diver *says* ("says Open Water", es
  "dice Open Water"), and a stated "no card" is "Not certified yet". Either of those wears the
  warning tone the certification phrase wears everywhere (`welcomeDockLineUnchecked`,
  `src/i18n/welcome-cue-labels.ts`). **Nitrox is never on it**: a greeting is not a fill
  clearance, and enriched air is the fill station's question. It informs and gates nothing; the
  boarding gate is readiness. It may end with the diver's own **hello choice** (`welcome_hello`:
  first ocean dive, celebrating something, a little nervous), asked on `/ready` under the same
  yes as the cue, a fixed choice and never free text, cleared when the yes is taken back. A
  booking's free text never reaches the line.
- **Snag** — a problem a crew member wrote against one pre-departure checklist line on one boat
  ("VHF crackles on 16"), carried to that boat's next departures above their checklist until a
  crew says **Fixed**; **Still there** keeps it open and names who looked last. Today holds one
  row per open snag for the owner, manager and captain. A snag belongs to the boat, not the departure: a departure with no
  boat cannot hold one, and a fixed snag is never reopened (a recurring problem is a new note).
  Informs, never gates, like the checklist it hangs from (ADR
  [20260824-pre-departure-safety-check](../../architecture/decisions/20260824-pre-departure-safety-check.md)).
  Stored in `boat_snags`, never on the append-only `pre_departure_check_events`. The saved
  offline manifest carries the open ones read-only, and the departure log lists those open when
  the boat sailed (`snagsOpenWhenSailed`).
- **Day load-out** — tomorrow's cylinders and rental pieces added across every departure of one
  shop day, said on Today's evening as "Tomorrow from tonight" and on the printed packet
  (`/print?day=tomorrow`). Tanks are (divers + diving crew) × dives, one cylinder per diver per
  dive, with nitrox counted only for seats with a verified card. A count, never a fill log
  ([H-20260730-nitrox-fill-station-procedure](../human-decisions/H-20260730-nitrox-fill-station-procedure.md)): each cylinder is still analyzed and signed for at the
  fill station. It shows once today's boats are past their last scheduled return, or on a day
  with none (`loadOutDue`, `dayLoadOut` in `src/features/day/today/closeout.ts`).
- **Back from the boat** — the Gear page's list, once a departure is home, of every unit that went
  out on it and is still out, one row per unit: **Back**, or **Back with a problem** with words,
  which closes it as a service concern and can pull the unit to Needs service in the same act
  (ticked from the start for a regulator, BCD or cylinder). Keyed to the departure, unlike the
  register's due-back-by-date panel (`listTripUnitsToCheckIn`, `returnTripGearUnit`).
- **Last time line** — under each planned dive, the newest earlier visit to that site: the last
  live dive there in the crew's own words, or the last plan that moved elsewhere, whichever is
  later ("Molasses: last dived Mon, Oct 12 (Sal Moretti): visibility 40 ft"). Never the
  departure's own log; deleted dives and departures are left out. Informs, gates nothing
  (`lastAtSites`, `src/features/sites/site-history/rules.ts`).

- **Today shop-day catch-up** — the staff member's view of new desk lines across the shop's
  departures for one local day. Each reader has an independent first-view snapshot and acknowledges
  only the events shown; their own actions are not news to them. Today marks are separate from the
  per-reader, per-departure manifest catch-up marks, so acknowledging one does not clear the other.

- **Conservation record** — a shop-attributed, quantified action on a returned departure: litter
  collected in kilograms or whole items, fishing line removed in meters, or lionfish removed as a
  whole-fish count under local invasive-species rules. Lionfish counts record removal or collection,
  not sightings or an assumption that lionfish are invasive everywhere. Staff can record,
  correct and delete entries in the departure’s Edit trip view. A revision refuses stale edits;
  deletion is soft. Live entries appear on that departure’s diver recap with the shop’s optional
  location and collection note, never as an inferred ecological benefit or a diver’s achievement.
  Settings → Features controls every editor and recap door without deleting the records.
  The shop export includes the record, recorder, revision and deletion state. This is independent
  of standing shop commitments, site briefing notes and conservation fees.

**Recovery follow-up** — The shop’s recorded follow-through with a diver affected by a canceled departure: awaiting contact or a decision, no replacement requested, or an explicitly confirmed replacement booking. Its history does not establish that a notification arrived, a refund completed, or a diver is ready to board.

- **Priority recovery alternative** — An existing shore or pool departure staff choose to put first
  among a canceled departure’s rebooking options. It is offered only to divers who qualify while
  space remains; it reserves neither a place nor a facility. Choosing it does not move a booking,
  change a refund, or establish that the diver has accepted it.

- **Classroom recovery activity** — A complimentary, non-diving activity arranged after a departure cancellation. A prepared offer is neither sent nor accepted. Staff confirm a place after contact; this is not attendance, a booking, course completion or certification, and the original refund process continues. Erasure does not release a promised place; staff cancel it explicitly. ADR [20261116-complimentary-classroom-recovery](../../architecture/decisions/20261116-complimentary-classroom-recovery.md).

- **Boat tag** — a printed tag (QR, optionally an NFC sticker) fixed to a boat. Its link names the
  boat by a signed id and carries no session: a signed-in crew member of that shop lands on the
  boat's departure for today by meeting day, so a course's day two counts. A departure someone may
  still be out from comes first (an after-dive count open, a seat recorded not back aboard, an
  at-sea tap); else the next one not yet back, else the last. Anyone else sees a closed door or
  sign-in (`src/features/crew-and-boats/boat-tag/`).
- **Dock Board** — the shop's wall screen of today's departures by meeting day, opened by one
  reusable link an owner or manager makes in Settings and can turn off. It shows each boat, time,
  stage, captain's first name and who is ready, as first name and last initial only, never a reason
  or anything medical. The stage is the crew's tap, never the clock alone: Boarding only on a
  Boarding tap, Out on the water on an at-sea tap or once the departure counts as sailed, Weather
  hold while the crew holds it (over Scheduled and Boarding), else Scheduled. Names drop only once
  the boat has sailed. Past three minutes without a refresh it says "Not updated since"
  (`src/features/boarding/dock-board/`).
- **Area** — a stretch of water The water today has a page for, kept by hand in
  `src/features/public-site/water-areas.ts`: a name, a time zone, one offshore point the forecast
  is read at, and a NOAA tide station. A shop or catalog site belongs to every area whose point is
  within 40 km of it, so one shop can sit in two. Not the dive-site catalog's areas
  (`src/content/dive-areas.ts`), which file sites by address.
- **The water today** — DiveDay's public page per area (`/water/<area>`, listed at `/water`): wind,
  seas, water temperature, tides and sun for the morning, yesterday's crew records from listed shops
  inside the area whose Morning Report is on, and those shops' public fun dives with open seats today
  (tomorrow when today has none). Numbers and records only; it never says how good the diving will
  be (`src/features/public-site/water-today/`).
- **Morning Report** — a shop's public page (`/s/<shop>/conditions`) behind its own Features switch,
  off until the owner turns it on; while on, the dive record's Visibility and Current fields say
  they are shown there. It lists the last seven days of dives crew recorded after the dive (site,
  visibility, current, species seen) as facts, never a forecast, and the next public fun dive with
  open seats that is not on a weather hold. Not the **marine forecast** (`publicConditions`), the
  automated outlook on a trip page (`src/features/public-site/morning-report/`).
