# `src/lib/safety/incident-export.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## IncidentCertificationEvidence

Incident-ready export: one departure's recorded safety evidence, assembled
into a single document a shop can hand to authorities or insurers.

Two rules govern everything in this file:

1. **Recorded facts only.** The document restates what staff and divers
   recorded, each with its timestamp and the person who recorded it. It
   never computes or implies a safety judgment — there is no readiness
   verdict, no "this departure was safe" line, and nothing here re-derives a
   gate. The one derivation it performs is the same per-checkpoint roll-call
   label every manifest surface already shows (`rollCallLabel`), so this
   document can never disagree with the screen the crew used.
2. **Absence is stated, never blank.** A diver with no certification on
   file, a departure with no roll call yet, a waiver that is superseded or
   was never signed — each renders as an explicit code the UI words
   (`awaiting`, `not_sent`, an empty-timeline statement), because on this
   document a silent gap reads as a missing page.

Medical **answers never appear** (H-20260724-current-typed-name-explicit boundary): the waiver section carries
status, dates, and template version only. A `medical_review` state says a
review was required — never why.

Codes, not sentences, throughout — the route picks the words from
the staff bundle (`staff/incidentExport.json`). Every instant is an ISO-8601 UTC string;
the route formats it for the reader's locale in the shop's timezone.

## buddy

The buddy team staff put this diver on for this departure
(ADR 20260804-buddy-teams). A **recorded decision**, not a derived one:
who dived with whom is exactly the question an investigator asks first,
and it is a fact the shop entered, so it belongs on this document — with
its recorder and timestamp, like every other fact here.

`null` means no team was recorded, which the page states in words rather
than leaving blank — an unteamed diver is a normal boat, not a gap, and
plenty of shops record nothing at all.

Deliberately names and not booking ids, matching the offline snapshot:
the document prints names, and ids are projected out of the hash anyway.

The live manifest's split-team alert is deliberately not restated — and
"because it is derived" is *not* the reason (this document derives
`rollCallLabel`, the waiver's sign-once resolution, and every
`departureSummary` count). The reason is that `buddyAlertFor` collapses two
different facts into one code: a teammate a human recorded as not back
aboard, and a teammate with **no result recorded at all**. On a deck that
conflation is correct and urgent — both mean "go look". Afterwards
it would print a separation flag over what is usually an unfinished head
count, stating something louder than anyone actually recorded. The
per-checkpoint cells and the timeline carry both facts, distinctly.

## incidentExportContentHash

SHA-256 over the document's canonical JSON — the facts, not the rendered
words, so the same records hash identically in every locale. Field order is
fixed by construction above (`JSON.stringify` preserves insertion order),
which is what makes the hash reproducible.

Internal row ids are projected out before hashing: they never appear on the
printed document, so including them would make two visually identical
printouts "differ" — and a re-seeded or re-imported database would change
the code under a document whose every printed fact is unchanged. The hash
commits to exactly what a human can compare.

A crew member's `currentRatings` are projected out too: they are read from
the person as they stand today, not from the day's records, so a promotion
after the dive would otherwise change the code under a printout of the same
day, and every log printed before the field existed would stop matching.

**Versioned** ({@link INCIDENT_EXPORT_HASH_VERSION}). Version 1 is the recipe
every log printed before this change was sealed with: no roster changes, no
incident reports, no version. Asked for version 1, this drops exactly those,
so an old printout still checks against a fresh export of the same records,
and it refuses a log holding anything version 2 added, which no version-1
code can honestly seal. Version 2 adds both, and the version
number itself, so no version-2 code can pass for a version-1 one. Version 3
excludes mutable current cards and seals the boarding snapshot, including
explicit unavailability; earlier versions refuse a captured snapshot.
Version 4 seals a seat governed by a superseded referral no physician
cleared as that hold; asked for 1 to 3, such a seat hashes as the `not_sent`
those versions printed.

Version 2 also leaves out **when the log was made and for whom**: the page
builds it as it is read, by whoever reads it, so sealing either made every
code unrepeatable. Both are still printed (ADR 20261016-departure-log-code-v2).
