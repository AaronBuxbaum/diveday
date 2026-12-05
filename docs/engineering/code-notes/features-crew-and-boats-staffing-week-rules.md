# `src/features/crew-and-boats/staffing-week/rules.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## crewGapFor

**The one decision of a departure's crew gap**, read by the
staffing week (`src/features/crew-and-boats/staffing/store.ts`) and Today's crew rows
(`src/features/day/today/today-crew-gap-rows.ts`), so the two cannot disagree about whether
a boat is short. Pure: the counts come in, a code comes out.

The agency training ratio first (`courseCrewGap`): a course session missing
its instructor is the more precise fact, and firing the shop's own target
underneath it would name one gap in two vocabularies. Then the shop's own
target (`divemasterRatioGap`), which reaches every departure it runs rather
than only the courses, and owns the two exemptions: a self-guided departure,
and one with nobody booked. Divers only (ADR 20261007-participant-types):
the ratio is a scuba-guiding ratio, and a snorkeler or a rider is not
supervised underwater.

**No crew outranks the instructor gap**. A course session with
no crew at all satisfies both rules, and issue #732 settled that a departure
carries one row; the course gap winning outright meant an empty boat read as
"Course needs instructor", which a staffer takes to mean a divemaster is
already aboard. `divemasterRatioGap` decides, not a bare zero count, because
the count alone is also true where "No crew" would be wrong: a self-guided
departure wants no supervisor, and one with nobody booked has no one to
supervise. Both keep the instructor gap, which stays true and actionable.

Which zero-crew code is the course/fun-dive split, read off `courseGap`
rather than the course so the two cannot disagree: with nobody in the water
`courseCrewGap` returns `no_instructor` for exactly the sessions with a
course. `uncrewed_course` says both words, because only an instructor closes
a course gap.

Two things this is safe because of. Neither ratio code can be suppressed by
the zero-crew case: both require `instructorCount >= 1`
(src/lib/training/course-ratios.ts), which forces a non-zero in-water count. And the
shop's `diversPerDivemaster` cannot route a departure between the rows: with
divers aboard and nobody in the water, `ceil(divers / ratio) >= 1` across the
whole legal range, so `under_target` always holds and only the two
exemptions decide.

## viewerAskWontClose

The reader is in this departure's story — they may ask for it, they have
asked, or they are already on its crew — and their being aboard will not
close it: an intro session's cap is instructor-to-student,
and they hold no instructor role.

**It informs, never gates** — the same rule `src/lib/crew-and-boats/crew-requests.ts`
states for a blackout. The owner chose to warn rather than refuse: a
divemaster on a DSD session is a legitimate ask (a second pair of hands in
the water is worth having), so `viewerMayRequest` is untouched by this and
the write is unchanged. What the line stops is the roster *reading* as
closed once the request is approved.

Deliberately **not** tied to the button being on screen. It shipped as
"may request and would not close it", so the divemaster read it once,
tapped, and `already_requested` took it away at the moment the belief it
corrects ("I asked, so that shift is answered") sets in — and somebody
already rostered on an over-ratio intro session, the most operationally
live case there is, never saw it at all. A genuine blackout still hides it,
because there is nothing there for the reader to be wrong about.
