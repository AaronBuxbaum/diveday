# `src/db/sites/dive-sites.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## confirmedStationWrite

**What `tide_station_confirmed` is allowed to become, given the id this
write carries** — issue #1731, ADR 20260907-noaa-tide-predictions'
2026-09-10 amendment.

The acknowledgement answers one *pairing*: this site's coordinates against
this station's position. The editor posts the id and the tick in the same
submission, so a staffer who acknowledged Galveston and then mistyped seven
different digits would otherwise carry the acknowledgement onto a station
nobody has looked at — and the prompt that exists to catch that typo would
never render again.

So the tick survives only where the id does not move: `false` outright when
nothing is claimed or the site has no station at all, and otherwise a
comparison evaluated **inside the `UPDATE`** against the id the row still
holds. One statement rather than read-then-write, so a concurrent save
cannot land in the gap.

It lives here rather than in `parseDiveSiteForm` on purpose: a caller that
never sees the form — a copy, an import, a test — cannot skip a rule the
writer applies.

## UpcomingSiteDeparture

A departure a diver can still buy a seat on, as the public site page lists it.

The staff twin above ({@link listUpcomingTripsForSite}) answers "what is on
the books here" and is right to include a private charter; this one is read
by a stranger, so it wears the same scope the storefront's own schedule
does — live, scheduled, **not private**, inside the hour's late-arrival
buffer — and counts live bookings so the page can say how much room is left.

"Live" is `liveBookingJoin` — the seats somebody is actually holding — and
not "every booking but cancelled". A stranger reading this page must be told
the same number `createBooking` will honour a second later: with the looser
predicate, the moment the desk released a seat (`bookings.status =
"no_show"`) this page said **Full** while the trip page and the booking
transaction agreed there was room, and the only person who saw the lie was
the one who could not sign in to check.

The site match is an `exists` over `trip_dives` rather than a join, because a
two-tank day on one mooring names the site twice and a join would both
duplicate the row and multiply the seat count by two.
