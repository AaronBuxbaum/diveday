# `src/features/records/anonymize.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## activityMessageNameMatch

A **word-boundary**, case-insensitive match of the stored name against the
names an activity row carries, or `undefined` when the name is too short to
be used as a handle at all (see {@link MIN_NAME_MATCH_CHARS}).

**Every value, one at a time — never the payload's own serialization.** Since
issue #1655 a row holds a code and the names its sentence needs, and the two
obvious ways to reach those names are both wrong:

`params::text` renders the *keys* too — `{"actor": "…", "diver": "…"}` — and
every key is a fixed word of three or more characters sitting between
non-word characters, which is exactly what `\y` anchors onto. A diver who
typed their name as `Diver` on a public booking form and then asked to be
forgotten would have taken the shop's whole trail with them, irreversibly,
inside this transaction: every seating, check-in and note carries that key.
It is `MIN_NAME_MATCH_CHARS`' own hazard reached through a different door.

The same rendering also *escapes* — a quote becomes `\"`, a backslash `\\` —
while the pattern is built from the name as stored, so `Bea "Bee" Ochoa`
would have slipped past it. That is not a near-miss: a `recordTripActivity`
row other than a roster change (which names its subject) carries no booking and no subject, so
this pass is the **only**
handle on it, and her name would have stood in the trail after her own erasure.

`jsonb_each_text` answers both at once. It hands back each value **decoded**,
so keys are out of scope and JSON escaping never enters the comparison.

Deliberately not a substring (`ILIKE '%name%'`) match: a substring pattern
built from a two-character name — `Al`, `An`, `Ed` — matches inside `Dana`,
`manifest`, `changed`, `credited`, and would irreversibly replace most of a
shop's operational history with `[redacted]` inside the erasure transaction.
`\y` anchors both ends of the name to a word boundary, so `An` matches the
word `An` and nothing else. The anchors are applied only where the name's
own first/last character is a word character — `\y` between two non-word
characters is never a boundary, so anchoring a name like `Ana.` at the
trailing `.` would match nothing at all.
