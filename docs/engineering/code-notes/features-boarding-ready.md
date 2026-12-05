# `src/features/boarding/ready.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## meetingDayRows

**What `/ready` says in the first paint after a booking**, and nothing else.

The page after a booking POST used to hold the diver on a whole-page
skeleton until {@link getReadyPageData} had finished, and that loader reads
the departure's entire readiness roster before it returns. The masthead and
the "You've got a seat" card need none of it: whose shop, which departure,
when, when to be at the dock, and who to greet. That is one row, so the page
paints it from this read and streams the thread in under it.

Keyed by a booking id the caller has already verified through the readiness
capability; it reads only that booking's own row, its departure and its
shop, and authorizes nothing. The two `Cancelled` flags are there so the page
can decline the fast path for a seat or departure that is already gone and
fall through to the full loader, which owns those terminal cards.

The greeting follows {@link getReadyPageData}'s rule word for word: a booking
whose identity is held greets the name it was booked under, never the
matched record's (`src/features/boarding/ready.test.ts` holds the two to each other).

**It reads no readiness, deliberately**, which is why the card it feeds
claims a seat and never boarding ("You've got a seat", not "You're on the boat"). A diver held
for medical review, short
a certification level, with a held identity or under a course's minimum age
still holds the seat, so the card is true of them; whether they board is the
thread's to say, directly under it.
