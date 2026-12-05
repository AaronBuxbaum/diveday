# `src/lib/waivers/waivers.ts`: the long form of its comments

Each section is the reasoning that sat in the comment above the named declaration, moved here so the code reads in one screen. The code keeps the first paragraph and points here. Read a section before you change what it describes; delete one when its code goes.

## effectiveWaiverForBooking

The single waiver record that governs a booking's readiness once the
sign-once rule is applied.

A live medical hold on this booking blocks it outright. Otherwise the most
recent clean, current signature — the booking's own or one carried from
another of the diver's bookings — stands, unless the diver has an unresolved
medical hold that is no older than it: a health disclosure made at or after
the last clean signature means the signature can no longer be trusted, so it
fails closed to that hold. With neither a current signature nor a hold, the
booking's own live record (pending/expired) drives the send flow; a stale
completed record never reads as complete.

`personSignedWaivers` is the diver's signed evidence at the shop — completed
and medical-review records. Superseded ones are there only as a referral no
physician cleared, which still outranks the signatures older than it
({@link isUnclearedReferral}), or a clean signature a fresh link replaced,
which no currency check lets stand.

With `asOf`, every record is read as it stood then ({@link recordAsOf}), so
the departure log names only what existed when the diver boarded. Live readers pass none and see
every record, however fresh.

## SeatWaiverStanding

**What one seat's waiver stands at, in the one word list**.

{@link waiverStanding} reads one record, so a seat read through it alone
cannot say what the diver record says: a release the diver signed and
outlived reads `none` ("Send waiver") where the diver record reads `lapsed`,
and a minor's solo signature reads `signed` beside the guardian blocker. This
is the seat's own reading, over what the readiness engine already resolved
for it (`effectiveWaiverForBooking` / `effectiveReleaseForRiderSeat`,
`releaseLapseForBooking`, the guardian rule), so the roster and the diver
record name the same standing. It changes no blocker: readiness is the gate,
and this is only the word and the desk's next step.

- `standing`: the seat's word. A refusal a staffer retired
  (`retireMedicalRefusal`) still governs the seat, so it stays
  `medical_not_cleared`.
- `control`: the word the desk's **next step** reads. It is `standing`,
  except on a retired refusal, where it speaks for the fresh release the seat
  now carries (sent, expired, signed against terms the shop has since
  changed, or not yet) so a refusal-then-re-sign never leaves the desk with
  nothing to do.
- `refusalRetired`: the physician's "no" is on a record a fresh link
  replaced.

## overriddenReferralAt

**A referral this signature stands over, that nobody ever resolved**
— the date of it, or null in the ordinary case.

The sign-once rules are deliberately symmetric: a disclosure made *at or
after* the last clean signature invalidates it (fail-closed, and correct),
and a clean signature made *after* a disclosure ends the hold. The second
half is the hole. A diver referred to a physician who is simply sent a
fresh link and answers "no" to everything is boarded, with no doctor
anywhere in it and no trace on the surfaces a crew reads.

This does not change that — whether a mis-tapped questionnaire should
strand a diver until a letter arrives is a call for a person to make, not
an agent. It makes it **visible**: the crew and the diver's record both say
that the release standing today replaced a referral rather than answering
it, and staff decide. Derived on every read, never stored, so it cannot
drift from the records it describes.

**The owner kept the override** (amending H-20261007-after-physician-says-no):
a later clean release may stand over an unresolved referral, and the
warning links back to it ({@link overriddenReferral}).

## overriddenRefusal

**The physician's "no" a standing clean signature sits on top of** — the
refused record and when the physician's answer was recorded, or null in the
ordinary case.

A diver a physician did not clear gets back on a boat by signing a new
release, and a clean one clears them without a second physician (Aaron,
2026-10-07, issue #2158: "allow a waiver without, but show a warning that a
previous waiver had a physician say no (with link)"). This is the warning:
every surface that shows the standing release also says that a physician did
not clear this diver, and links to the refused record, so the crew decides
with the refusal in view.

A refusal stops being worth a warning only when a physician has since
cleared the diver **on everything the refusal was about**: a clearance
decided after the "no" (by the evaluation's date, not the signature's — two
referrals can be answered out of order) on a record that flagged at least
every question the refused one did. An ENT clearing ears says nothing about
a cardiologist's "no". Separate from
{@link overriddenReferralAt}, which leaves refusals out, so one record is
never warned about twice.
