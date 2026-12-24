# H-20261224-drawings-not-pinned: Does a change to a real screen stop until its marketing drawing is looked at?

- **Status:** Implemented
- **Human owner:** Product owner

## Decision or approval needed

**Does a change to a screen that a marketing page draws stop until someone re-reads the drawing?** Each drawing stored a fingerprint of the code it was drawn from, so any edit to that code failed a check, and two branches that touched one screen conflicted on the fingerprint.

## Minimum outcome to record

Whether the check stays a stop, and what still catches a drawing that no longer matches.

## Outcome

**Asked for 2026-12-24 (Aaron Buxbaum, in the project chat):** "Let's build all 6 of the open poteto ideas in parallel." One of the six, named to him in the thread, was "marketing drawings no longer pinned to code".

- `scripts/check-mockup-mirrors.mjs` still refuses a drawing whose source file is gone.
- Nothing now notices a screen that changed while its drawing did not. The marketing claims policy still applies to a drawing, and a person editing a marketing page compares it with the screen.

## Unblocks / follow-up

None.

Part of the [human decision log](README.md#decision-register).
