# Records and evidence

- **Executed dive** — what a departure *actually* dived, as opposed to what it planned. One
  `executed_dives` row per dive number per trip, carrying the site actually visited, entry and
  exit times, max depth and observed conditions, written by crew at the rail from the manifest's
  `after_dive_N` checkpoint. Distinct from a **trip dive** (`trip_dives`), which is the *plan*.
  It informs and never gates: no readiness, admission or boarding decision reads it. It is,
  however, evidence — `buildIncidentExport` renders it into a SHA-256-sealed document for an
  investigator or a treating physician, which is why a dive nobody logged must read as *not
  recorded* rather than being interpolated from its neighbours.
- **Dispute sheet** — a seat's printable attendance record for a card dispute
  (`/shop/<slug>/orders/<id>/print/dispute`, issue #2390): the order, the diver's signed waiver (title,
  version, signed-at, typed name), the check-in, one roll-call row per planned checkpoint (aboard, not
  aboard or not recorded, with time and recorder) and what staff did, drawn from a closed allowlist of
  activity codes. Owner and manager only (`can(…, "exportDisputeSheet")`). Built as a **closed list, not a
  filter**: it selects named columns and never the waiver's status or medical answers, so a physician
  referral cannot be inferred from it. It shows the newest release signed *before departure*, because
  one signed after the boat left proves nothing about the morning. Not the **incident export**, which
  is the sealed record for an investigator or physician.
- **Marine-life catalog** — DiveDay's own list of wider-Caribbean species
  (`src/lib/sites/marine-life-catalog.ts`): a slug, a Latin binomial, a category and a photo, and no prose
  at all. Every word a person reads about one is DiveDay's, written once in every language and
  resolved at render (`src/i18n/marine-life-labels.ts`, ADR 20260813-marine-life-is-diveday-copy). A
  shop **picks** from it and never writes into it; a species we do not carry is refused by the picker
  and the ask lands in `marine_life_requests`. The opposite contract to a **site template** or a
  **course template**, whose words are copied onto the shop's row and owned by the shop from then on:
  a dive plan for one reef is the shop's to write, and what a stoplight parrotfish looks like is the
  same sentence for every shop in the Caribbean.
- **Dive area** — a named stretch of coast DiveDay's dive-site catalog is organised and measured
  by (`src/content/dive-areas.ts`): the Upper Keys, Bonaire, Cozumel. Each **site template** names
  one. An area carries where it is as an address says it (a country, and a subdivision where the
  country holds other places), which is what decides whether the catalog is offered to a shop, and
  it is the grain of the catalog's coverage promise. Not a **dive site**, which is one shop's place.
- **Coverage denominator** — the named sites shops in one **dive area** actually run, drawn up
  from public lists (a marine-park or mooring list, operators' site lists) into
  `src/content/coverage/<area>.json`, each mapped to the template that defines it or to none. What
  "the catalog covers 80% of an area" is measured against; an area is **promised** once it reaches
  that, and may not fall back (`pnpm content:coverage`). The **marine-life catalog** is measured the
  same way, one denominator per animal group in `src/content/species-coverage.json`: fish from
  REEF survey sighting frequencies, everything else from iNaturalist observation counts.
- **Photo ledger** — one record per photograph DiveDay bundles for its starting content, and one
  entry per template that was searched for and has none worth bundling
  (`src/content/photo-records.json`). It says where a file came from, under what licence, how big
  the original was and the day a person looked at it and kept it. Written only by
  `pnpm content:photos`; the folders' credit lists are rendered from it.
- **Person photo** — an optional picture of a diver, added by a live staffer or through the diver's
  delivered readiness link and shown beside their name on staff surfaces. Real diver uploads use
  `people.diver_photo_path` and authenticated delivery; public staff and fictional demo portraits
  remain separate. Initials stand in without a photo. A held seat, printed sheet and offline copy
  show no photo. Removing or erasing the reference retires the stored object for cleanup; copies
  already downloaded cannot be recalled.
- **How it went** — the owner's short account of one departure (`howItWent`,
  `src/features/day/how-it-went/`; the page `/shop/<slug>/trips/<id>/how-it-went`, linked from
  Wrapped up). Each head count gives the divers and the crew recorded aboard (never summed, since
  one person may hold a seat and crew), who was not back, who two devices disagree on (not counted
  either way), who **Didn't sail**, and who has no result. After a dive, "no result" names everyone
  an earlier count recorded aboard even when nobody started that count, because a count nobody took
  is never read as everyone back (**Unaccounted for**). A diver recorded not back and later back
  aboard keeps both times. It also lists what was **sorted before boarding**: a waiver signed, a
  card checked (as captured at boarding) or a rental fit stated during the departure, no later
  than the diver's dock mark, and "not known" when no dock count was taken. It names who was
  turned away and who boarded while blocked (the boarding event's own snapshot). Waivers are
  split into signed ahead, on the day, after the departure, waiting on a doctor, not cleared, and
  not signed. Owner-only, on the departure log's gate. Each owner is emailed a link to it once the
  **recap** is due, for a departure somebody counted (`sendDueHowItWentEmails`; off per owner in
  their email settings); the email names nobody. This is not the diver's **recap**.
- **Field guide** — the faces a **dive site** is known for: up to eight catalog species a shop picks
  for that site (`dive_site_creatures`, `MAX_SITE_CREATURES`), in the order it chose. A **briefing
  selection**, not an inventory — the point is to tell a diver what to *expect*, so it holds the
  animals a reef shows reliably and not the ones it occasionally produces. A claim about a **place**,
  standing and future-tense, and never evidence that anybody saw anything.
- **Observed species** — one catalog species a crew member recorded on one **executed dive**
  (`executed_dives.observed_species_slug`, issue #1190). A claim about a **moment**: it exists only
  because somebody wrote it down, and is never inferred from the site's field guide — the two draw
  from the same catalog and mean opposite things, which is why they are separate columns. Drawn from
  the **whole catalog** rather than from the site's guide, because a sighting is worth recording
  precisely when it was not the usual: the guide holds the blue tang, and the eagle ray is what a
  diver climbs the ladder talking about. Informs and gates nothing, and it is an ornament rather than
  evidence — an unusable slug is dropped so the dive record still saves. Null means nobody said,
  never "all good".
- **What you might see** — the shopfront's shelf of the species this shop's crews logged most
  often in the current calendar month, across every past season, read on the shop's clock
  (`monthSightings`, `src/features/sites/month-sightings/rules.ts`). Each line is a frequency over the month's
  departures that left a record, "Seen on 6 of our 9 March trips", never a promise. Silent until at
  least eight such departures exist (`MIN_MONTH_TRIPS`, so one departure moves a rate by at most
  12.5 points) and a species was seen on at least two; at most four species. Deleted departures and
  rehearsals are not evidence.
- **Sighting** — a species the crew tapped after a dive, tallied per **departure** and per **dive
  site** (`trip_sightings`, slice 20r). One live row per species per site per departure carrying a
  count: the first tap writes it at one, a second tap on the same chip counts a second animal. The
  third of the three things that draw from the marine-life catalog, and the only one a diver
  deciding on a Saturday can read as a *frequency* — a **field guide** is the shop's standing claim
  about a place, an **Observed species** is one line on one dive's record, and a sighting is what
  adds up over a month into "seen here this month: southern stingray on 2 of 3 logged dives here".
  Nothing to do with a **Card sighting**, which is a staffer reading a certification card in their
  own hands; the two share only the English word, and neither is ever evidence for the other. The
  crew can choose from the full catalog or record their own words. Custom sightings retain their
  original label for divers to read, combine case/spacing variants into one tally, and never
  enter future preset chips or the catalog. Refused too on a departure that has not
  sailed (`hasSailed`) — a boat still alongside has seen nothing. Informs and gates nothing — it
  sits nowhere near the roll call's commit path or the manifest's head count — and it never
  promises: a site's summary counts *logged* dives in a trailing month, dates itself to the
  departure rather than to the tap, and says what was logged and when, never what a diver will see.
  ADR [20261110-custom-sightings-are-crew-words](../../architecture/decisions/20261110-custom-sightings-are-crew-words.md).
- **Earliest flight** — the instant DiveDay's fixed preflight wait ends, after the day's diving
  (`src/lib/safety/fly-safe.ts`, issue #1425). **Never a clearance, and since #1433 the copy does not
  read as one**: whether a diver may fly is between them, their profile and their physician, and a
  shop knows one interval — so the sentence asks them to wait at least until this instant rather
  than telling them they may go, and attributes both the number and the practice. DiveDay's fixed hours
  (`DEFAULT_FLY_SAFE_HOURS`: 18 single, 24 repetitive, above DAN's published minimums of 12 and 18) counted from
  the **last recorded exit**, or from the **buffered return** — the scheduled return plus the
  one-hour departure buffer — once the boat is home by that buffer. The gate and the anchor are the
  same instant on purpose: a boat that came in late must not read an hour early in a sentence that
  ends by citing DAN. *Repetitive* by any of three routes — the day held more than one dive by the
  record, or by the plan, or **this diver already had a dive day at this shop on one of the two
  local days before the departure** (issue #1439). That third route is DiveDay's *reading* of DAN's
  "multiple days of diving", not a quotation: DAN publishes no window for that clause. It counts
  local calendar days in the shop's own zone rather than a span of hours, because two boats leaving
  at the same time on consecutive days are exactly 24 hours apart — and 25 across a fall-back
  boundary — so an hours window let the tide and the clock change decide the answer. The evidence is
  a live booking on a live departure the shop still says ran, not a dive log row: crews do not
  reliably log, and requiring a row would have let today's boat speak from its plan while
  yesterday's fell silent. The longer wait is the one that costs nothing if wrong, and reaching
  repetitive can never shorten one, because the fixed `repetitive` is longer than the fixed `single`.
  A record that is short of its plan, or missing its last exit, anchors on the return, never on an
  earlier dive. Rendered on the thread's after-state and in the recap email, in the shop's zone; and
  before the dive on `/ready`, in a **planned** form (`plannedFlySafeFrom`, `src/lib/safety/fly-safe.ts`)
  for a visitor booking the flight before the boat sails. The planned form anchors on the scheduled
  end plus an hour, and its sentence says that hour ("plus an hour in case we run late"). It goes
  repetitive when the departure plans more than one dive or the diver holds another dive day here
  inside the lookback window. It is said with weekday, date, time and zone, because it is read days
  ahead and from other zones. It answers a diver's seat only, and stays **silent** past
  no-decompression limits, with no scheduled end, or when the diver's next seat with the shop
  starts before the time it would name (that boat's own page says the time). A **held seat** names
  no clock time, because nobody knows which other days its diver dives: it says the reminder's
  hours-only sentence below with the repetitive 24 hours, whatever the plan, and stays silent on a
  boat marked past no-decompression limits. An earlier marked boat cannot silence it, since reading
  the matched diver's days would tell the link's holder about them. The **night-before
  reminder email** carries the same planned rule in **hours only**, never a clock time, because a
  late boat would make a time wrong (H-20261022-reminder-fly-safe-in): "Plan to fly no earlier than 24 hours after your last
  dive, and longer if you make decompression stops", only when this is the diver's last seat with
  the shop (any later seat, however far ahead, silences it) and silent wherever the planned form
  is (`readReminderFlySafeHours`, `src/db/safety/fly-safe-plan.ts`). A seat that email told records the
  hours (`bookings.fly_safe_hours_told`) and a sealed ledger of each recipient and interval. A
  possible exposure is reserved before sending; confirmed provider acceptance is recorded separately.
  After a move, reminder delivery, or trip edit, each uncorrected exposure is compared to the
  current itinerary; when it changes or becomes unavailable, its recipient is asked to check with
  the crew.
  A historical or unreadable recipient cannot be inferred from a current address: staff are asked
  to review the affected departure's roster and contact its divers. The save stands whatever the
  send does. Correction claims expire and retry; provider acceptance and mailbox order are distinct.
  Both before-the-dive sentences end on the decompression clause, because they are read before
  anyone knows whether the dive will need stops, and DAN gives no figure for one that does. The
  sentence states its reason on the two routes a diver cannot check for themselves — the earlier
  day, which is nowhere on a recap of today, and the multi-dive *plan*, whose figure can be more
  than the diver dived — because neither surface carries a dive count at all: the record card
  dropped "{n} dives logged" on 2026-08-28, and the email is a greeting, the sites, this sentence
  and a link. The recorded-dive route needs no clause, because the diver was in the water for those
  dives. The sentence names the **shop** as the author of the figure and DAN as the practice behind
  it, because DAN publishes 12 and 18 and a shop may sit above them. The lead-in states the interval
  for the same reason. It read "Fly-safe from {when}:" until issue #1433, and DAN's interval is a
  minimum that lowers DCS risk without removing it, so "safe" was the one word in the sentence that
  read as a verdict — in Spanish twice over, where "Puedes volar" is literally *you can fly*. A
  departure the shop marks as **decompression diving** (`trips.exceeds_no_deco_limits`, H-20260916-may-diveday-assert-about,
  issue #1555) gets no earliest flight at all, because DAN gives no figure for a dive that took
  stops, and neither does a later departure for a diver who sailed on a marked one earlier in the
  same lookback window (a morning decompression boat before an afternoon one); one nobody marked is
  read as no-decompression. Two things it deliberately cannot know:
  any dive not booked at this shop, so a week with another
  operator is invisible; and that two days belong to one diver when the bookings carry no email — a
  walk-up is a fresh `people` row each time. Informs and gates nothing; never computed from a depth
  profile, which is a dive computer's job.
- **Surface interval** — the time between one dive's exit and the next dive's entry. Only ever
  stated between **consecutively numbered** executed dives that were both recorded and do not
  overlap; anything else is "not recorded". An interval measured across a dive nobody logged
  overstates the diver's rest, which is the one direction this figure must never err.
- **Day profile** — what a shop's published rhythm says a departure will *look* like, laid over that
  departure's own dives and read on the public booking page before anybody has a seat: each dive's
  planned time in the water, the gap on the surface between two of them, and each site's maximum
  depth (`src/features/trips/day-profile.ts`, rendered in "The day"). Every figure is **planned, never
  observed** — the source is `shops.bottom_time_minutes` / `surface_interval_minutes`, a site's
  `expected_bottom_time_minutes` and a departure's `trip_dives.travel_minutes`, so the copy says
  "usually". "The day" opens with the two clock times the departure is scheduled to, when to be at
  the dock (on a shore or pool day, where to meet) and when it is back ("At the dock 2:00 PM · back
  about 6:00 PM", one-day charters only, `dayRhythmLine` over `dockDayTimeline`); the profile below
  that line states no clock of its own. Its gap is deliberately *not* the **surface interval**
  above, which is measured between two executed dives; and it never crosses a night, so a course
  weekend's day-one close and day-two open are two days rather than one long rest. The arithmetic is
  the dock-day timeline's own (`betweenDivesMinutes`), so the figure a diver reads before booking is
  the figure their thread reads after.
- **Counter link** — the QR a staffer shows on a party's waiver panel, or on the one-seat queue of
  a solo seat with no email and no textable number (issue #3984), so one diver signs their own
  seat's release, scanned with any phone, or the URL Copy link hands staff for a release with no
  seat (issue #3983): a `waiver_link` row in `capabilities` naming that release, alive to the end
  of the departure day (or of the day it was copied) and spent by the signature (issue #4064); the
  form says the time left in its last hour and saves each step (issue #3985), and a closed one
  asks the staff for a fresh code. It opens on any phone, shows the medical answers saved
  through that same code only on the phone that saved them, refuses a second
  signature, and its mint is a line on the diver's trail naming the staffer. It carries no
  readiness authority and opens no doctor's page; a fresh code leaves an earlier one working, and
  it dies when the seat changes hands or the release is superseded. A minor signs on it only when the desk confirmed a guardian is there
  for that very code, asked again at signing: on a seat's code (issue #4003), and on Copy link
  for a release with no seat, a minor by date of birth or "Under 18" on a seat still ahead (issue
  #4019) (ADR
  [20261105-waiver-folds-into-the-thread](../../architecture/decisions/20261105-waiver-folds-into-the-thread.md)).
  A minor's code is shown only after the staffer confirms a parent or guardian is present to
  co-sign, and that confirmation is on the minor's trail too.
- **Recap link epoch** — the number a recap link signs beside its booking (`bookings.recap_link_epoch`,
  issue #3982). The link opens only while the booking still holds that number; correcting the
  diver's email or phone moves it on for all their bookings, so a recap link mailed to the old
  address opens nothing, and the next one carries the new number.
- **Release link** — the link an email or a text carries to sign a release with no seat (issue
  #3983): a `release_link` row in `capabilities` naming that release, alive a week, spent by the
  signature, sent only to the contact on file and never shown to staff. A resend adds a link and
  closes none, so the one a diver is part-way through keeps working, and a failed send leaves the
  live one alone; once any link signs, the rest open nothing. Replacing a contact revokes it, an
  erasure deletes it, and a dead one
  lands on the rescue, which mails a fresh one to the address on file. A minor whose contact a
  party's lead typed is sent none (issue #4019). It never opens a seat's release (ADR
  [20261105-waiver-folds-into-the-thread](../../architecture/decisions/20261105-waiver-folds-into-the-thread.md),
  layer 6).
- **Door draft** — what one door typed into a release before signing (`waiver_drafts`, issue
  #4130): a counter code, a release link and the seat's thread each keep their own, so two
  doors typing at once never erase each other and each reopens to exactly what it saved. Never
  merged across doors, never sealed or exported; signing deletes every door's draft of the
  release, and so do a pending link moving to another diver and erasure.
- **Signed via** — which kind of door a signed release came through (`waiver_records.signed_via`,
  issue #4045): the diver's own link (`thread`), a counter code or Copy link (`counter`), the
  person who booked signing a child's seat (`party_door`), a release link (`release_link`), or a
  paper release the desk attested (`desk`). A kind, never a link: erasure deletes the links and
  keeps this. Sealed with the signature, and kept in the erased seal; an import has none. The
  signed record's "How" line says it.
- **Material generation** — a shop's explicit assertion that a new waiver version changes the
  bargain, and therefore that standing signatures no longer cover it
  (`waiver_materiality_decisions`, ADR
  [20260826-waiver-material-generations](../../architecture/decisions/20260826-waiver-material-generations.md)).
  It is **not** the display version number: a typo or a reformat increments the version and leaves
  the generation alone, so nobody is asked to sign again. DiveDay cannot infer legal materiality
  from a text diff and does not try — a human says so. Never reason about re-signing from the
  version number.
- **Staff credential** — a professional qualification a *staff member* holds (instructor rating,
  first-aid, boat licence), with an optional renewal date that raises a Today row as it approaches
  (`staff_credentials`). Distinct from a **certification**, which is always a diver's. Renewal is
  a calendar date, so it is good through the end of its own shop-local day. A renewal or correction
  appends a recorded state; a preexisting card's baseline cannot establish what was recorded earlier.
  ADR [20261027-staff-credential-history](../../architecture/decisions/20261027-staff-credential-history.md).
- **Supervision claim** — what Today, the staffing week and the trip page tell a staffer about who
  is supervising a departure in the water: the in-water crew count with each rostered
  professional's recorded ratings read (`courseCrewCountsByTrip`, `getTripOverview`). A rung is
  **lapsed** when at least one `instructor_rating` (for the instructor rung) or dive-professional
  rating (for the certified-assistant rung) is on file and every one of them renewed before the
  departure's last shop-local day (`lapsedRungs`, `src/lib/crew-and-boats/crew-roles.ts`); nothing on file, or no
  date on file, is not a lapse. Distinct from the **roster's claim** — the same count with no
  credential read — which the booking gate, the seat cap and the crew editor's refusals use, because
  H-20260825-staff-credentials-renewal-clock keeps a locally recorded renewal date from ever refusing a sale or an assignment (issue
  #1853). A rating recorded as issued after the first shop-local dive day cannot support this
  departure; if no other rating answers that rung, it is unverified and the surface asks staff to
  check the card rather than calling it expired. An unknown issue date keeps the existing no-date
  behavior. A surface showing a gap the two claims disagree about names who lapsed or is unverified.
- **Sailed with no crew on record** — a departure that went back in the month with nobody on its
  crew counted as sailing (`SafetyMonth.noCrewDepartures`, `src/features/safety/safety-report/rules.ts`; fourth
  review item 13). Its own figure on the Safety report, listed by name, because a departure with no
  crew never reaches the lapsed-credential check, so the emptiest record would otherwise read as
  the cleanest. "Who was the captain?" is an insurer's first question; zero here means every boat
  that sailed had somebody on record, never that nobody was asked. Boats only: "sailed" is a
  boat's word, so a shore day or pool session is never listed. A month in which no departure has
  a single crew row is a shop that does not roster crew here, so the figure gives way to one quiet
  line, "No crew recorded on any departure this month" (`noCrewOnRecord`; review F1); a month whose
  rostered crew were all recorded ashore did record crew, and lists its boats (review N7). Its
  denominator is the boats back, not every departure (dive-domain review N5). On the **Safety
  year** the figure is the sum of the months, each by that rule, so a month before the shop
  rostered crew adds no boats to the figure or to its denominator, which counts only the boats of
  months with crew on record (chain-r5 review F1); the year says how many months had none ("No crew
  recorded in 9 of 12 months").
- **Drill log** — the dated safety drills a shop held (`safety_drills`: emergency oxygen, missing
  diver, person overboard, fire; loop 5 row 2, roadmap E3/N-09), each with a date in the shop's
  calendar (never a future one, nor more than a year back), who took part (the shop's staff, `safety_drill_participants`) and
  a note. On the **Safety** tab and its printed sheet, one line per kind says how long since the
  last one ("Emergency oxygen: last drill 94 days ago", or "no drill on record") and a month lists the
  drills held in it, each with who logged it and when; the Safety tab's own gate (Reports) is the
  gate to log or delete one. A wrong entry is deleted softly, and the row keeps who deleted it
  (`deleted_by_person_id`). A record for an insurer renewal; it informs and never gates. Rule in
  `src/lib/safety/safety-drills.ts`, writer and readers in `src/features/safety/safety-drills.ts`.
- **Safety year** — the Safety report over a whole year (`/shop/<slug>/safety?year=`; fifth loop,
  item 33), the one page an insurer or broker is handed at renewal instead of twelve. Figures only,
  summing the year's months except the credentialed crew figure, which counts each person once across
  the year (`getSafetyYear`, `summarizeSafetyYear`; dive-domain review F1). A crew member counts as
  credentialed when every sailing has recorded credentials with no lapse or missing record. Printed, it
  names the shop, the days it covers and the zone ("January 1 to October 16, 2026 · Eastern
  Daylight Time") and the day it was printed, because an undated "so far" is worthless a month
  later. Incident reports count filed reports, with drafts named beside them ("3 filed · 1 draft"):
  a draft can still be discarded. The lists behind each figure stay on the months, and the year
  says so. The roll-call figure keeps "not closed" apart from "no roll call taken" (review F2). The
  boarding caveat says what the dock count proves: the rail records nobody as boarded while
  readiness blocks them, and a seat whose readiness changed after boarding is not separated
  (review F4). Live crew boarding marks can capture credential kind and dates in a single database
  statement, with its observation interval. The lapse figure uses that observed credential state only
  when the entire interval and the scheduled departure fall on the same shop-local start day; it
  judges date-based renewal through the departure's final shop-local day and does not establish the
  actual departure time. The snapshot carries credential type and dates, but not DiveDay's review
  status or confirmation from the issuer, so a date judged current is not a verified credential.
  A card issued after the scheduled start day cannot establish what was held for that departure. Offline,
  unmarked, mismatched-day and older records without an observation remain unavailable. An interval
  crossing midnight in the shop's zone cannot establish one observation day and is also unavailable.
  Current credentials remain on Team. The observed role is not captured, so the report identifies an
  empty credential file but does not judge whether cards answered the role at the mark. Erasure removes
  version history and boarding observations.
  Crew assignments and other facts still read as the shop's records stand today.
- **Undo offer** — what a reversible staff removal (a card archived, a note deleted, a diver
  removed) lands with: a kind and the ids its way back needs, carried in the landing's query
  (`undo=diver-card&undoPerson=…`) and posted back unchanged by the toast's Undo or the record's
  restore card to the one `undoAction`. Each kind's inverse is a row of the undo registry
  (`src/app/actions/undo-registry.ts`), never a server action of its own, and re-runs the live
  gate of the removal it reverses. The payload carries ids, never record text: a deleted note
  comes back as the same row, by id (issue #3701). The kinds and payloads are in
  `src/features/platform/undo.ts`. Not a
  **held send**: a removal has already happened, and Undo puts it back; a held send has not left
  yet, and Undo stops it.

- **Log entry file** — the recap's dive record as a download, a CSV row or a UDDF 3.2 `dive`, served by
  `/recap/<token>/log?format=csv|uddf` for the signed recap link's own departure (loop 5, row 13). It carries
  only what the shop wrote down, the same floor `DiveRecord` prints: the day and start time in the shop's
  zone, the shop, the trip, the recorded sites, and the crew's water temperature, visibility and surface
  line. No depth, bottom time or gas: those are the diver's own, added in the logbook app that opens it.
  Throttled and `no-store` like every capability door; a dead link, an unopened recap and an unknown format
  are one 404. `src/features/after-the-dive/dive-log-export.ts`.

- **Provider quota observation** — an identified provider resource's plan, allowance, reset
  period and dated source, separate from an owner-selected budget. Neon diagnostics compare
  identity-preserving project consumption only against matching recent supplied observations;
  absent evidence stays unknown. Cumulative GiB-months are not instantaneous storage size.
- **Computer dive** — a person's imported instrument recording, scoped to one shop and person.
  A source dive may contain several computers; each recording keeps its own source identifier,
  profile, gases and provenance. Missing measurements and timezone remain unknown. An import
  batch records a confirmed selection and retry identity. These records never feed operational
  safety, recency or shared executed dives. Annotations are separate from source evidence;
  deletion is reversible and legal erasure removes the personal data.
