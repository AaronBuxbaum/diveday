# 20261008-cert-check-extension — Check a card on the agency's own page from the staffer's browser

- **Status:** Accepted
- **Date:** 2026-10-08

## Context

No agency offers a certification API ([H-20261007-request-supported-c-card](../../product/human-decisions/README.md)), so [20260721-manual-certification](20260721-manual-certification.md) made certifying a manual lookup, and a card waiting for one carries a link to its agency's public lookup page (`src/features/certifications/agency-verification.ts`). The staffer still opens the page, types the diver in, reads the answer and comes back to tap **Mark certified**. DiveDay's servers cannot do that lookup for them: the pages are the agencies', meant for a person, and PADI's sits behind the shop's own member sign-in. The staffer's browser can. Aaron asked for a browser extension that does the lookup from there, shows only when installed, falls back to the link, and is offered from Settings ([H-20261008-cert-check-extension](../../product/human-decisions/README.md)).


## Decision

How each of these works, and the rules the filler and the judge follow, are in the
[runbook](../../engineering/cert-check-extension-runbook.md#how-a-check-works).

- **A Manifest V3 extension in `extension/`**, plain scripts with no build step and no
  dependencies, for Chrome and Edge. It asks only for the agencies' lookup hosts, `scripting` and
  `storage`, and its content script runs only on DiveDay's staff pages.
- **The extension carries words and decides nothing.** It fills the agency's own lookup form in a
  window it keeps for lookups and hands the page's text back. A signed-in page (PADI's Pros' Site)
  hands back only the diver's own lines.
- **The verdict is the server's.** `judgeAgencyPage` (`src/lib/certifications/agency-check/`)
  matches only a record that names the diver, carries the birth date or card number the lookup was
  typed with, states the claimed level (or a higher rung) in that agency's own wording, and says
  nothing limiting. Anything short of a match says which (`namesake`, `limited_card`,
  `level_unconfirmed`, `no_record`, `unreadable`) and writes nothing.
- **A match certifies the card with no second tap** (H-20261008-cert-check-extension), through the
  ordinary review, stamped `agency_checked_at` and the staffer whose browser ran it. The check's own
  Undo takes back only what it wrote.
- **Scope.** Pending and imported level cards below divemaster, and on a match the page's other
  nitrox and specialty cards, offered as pending and never certified by the check. A pending nitrox
  or specialty card with its own number has its own check. An unsighted self-declared level has
  the check too (2026-12-22, below).
- **PADI is checked in the staffer's own signed-in browser** (H-20261014-padi-divechek,
  H-20261008-padi-elearning-check): DiveChek for cards and the Pros' Site for eLearning, behind the
  shop's "PADI checks (beta)" switch. DiveDay never holds a PADI sign-in.
- **SSI is filled, never checked.** SSI asks the user to attest ownership or authorization, so the
  extension fills the known fields and the staffer accepts the terms and submits. It never reads the
  result, and the server refuses SSI page text.
- **A departure's "Check all"** is the one-card check, card after card, one in flight.
- **A check that cannot finish says why** and leaves the agency's link. It sends DiveDay only the
  page's shape in a fixed vocabulary, never its words.
- **The app finds the extension by a marker** on `<html>` and talks to it with `window.postMessage`;
  `src/lib/certifications/cert-check-extension.ts` and `extension/protocol.js` are the two copies of
  the wire format, held together by a test.

## Alternatives considered

- **A server-side scraper.** Rejected: it would be DiveDay's servers hitting the agencies' pages at volume from one address, which is what H-20261007-request-supported-c-card's "never fetches" stance was against, and it could never use a shop's PADI sign-in.
- **The extension judging the page itself.** Rejected: an extension update ships through store review, so the rule that certifies a card would be the slowest thing to fix and untestable in CI. Words in, verdict on the server, under tests.
- **A staffer's confirm tap on every match.** Aaron chose auto (H-20261008-cert-check-extension). The narrow match rule and Undo are what make that safe.
- **Chrome's `externally_connectable`.** Neater, but Chromium only; `postMessage` works in Firefox and Safari too.


## Consequences

- An agency that redesigns its page breaks that agency's check until the extension ships a fix. The
  check says the page has changed, DiveDay's log holds its shape, and the link is still there. CI
  cannot test against the live pages; the filler and the judge are tested on stand-ins.
- Phones never have it: mobile Chrome runs no extensions. It is a front-desk feature.
- "Checked with SSI by <staffer>" is the staffer's attestation that their browser read the agency's
  page, not proof the agency gave DiveDay: a staffer could post page text by hand, or a script on a
  DiveDay page could fake the extension's reply. Either reaches no further than Mark certified, with
  the same permission, and the review names the staffer either way.
- The extension sends the agency what its form asks for, as the staffer would by typing it. Only
  cards still waiting for a check build a lookup.
- The extension does not know a shop's PADI switch: the app draws no button and the server refuses
  a page posted for a shop with the switch off.
- Publishing to the Chrome Web Store needs DiveDay's developer account, a privacy policy and the
  host-permission justifications: a human step.
- The real agency pages are still to be seen; the runbook's "Only a real page can prove" lists what
  the first session must look for.
- Revisit when an agency offers an API, or if one objects to the lookup.

## Amendments

- **2026-10-15.** PADI checks wait for a per-shop switch; a name may span two labeled lines; the
  signed-in excerpt narrows to the diver's own records; a pending nitrox or specialty card gets its
  own check; a check that cannot finish sends its page shape, says `captcha` or `page_changed`, and
  Settings gains a minimum version, a readiness row and a dry run.
- **2026-10-23** (Aaron Buxbaum, H-20261014-padi-divechek). The PADI switch starts on for a new
  shop; "beta" stays until the real pages are seen.
- **2026-10-26.** SSI is filled for the staffer to submit, never read or certified; Check all
  leaves it out.
- **2026-12-04.** A higher rung on the diver's record matches a lower claim; a TDI card is checked
  on SDI's search; a name the page did not find is retried; Chrome's site access and a reloaded copy
  answer at once; every verdict is logged, and a card keeps its last one.
- **2026-12-22** (Aaron Buxbaum, #5045). A self-declared level is checked by name and birth date at
  NAUI, SDI, TDI, CMAS and PADI. A match certifies it at the level claimed. The number the diver
  typed is never looked up and is kept only if the page shows it, so a certified claim may have no
  number. The check's Undo makes it a claim again. No agency, GUE (searched by number) and SSI keep
  the card sighting.
- **2026-12-23** (Aaron Buxbaum, #5062). "Process with PADI" on a course roster opens PADI's student
  portal and fills in the student for a card this shop issued. The staffer submits; the extension
  presses nothing, reads nothing back and marks nothing sent. PADI first, MySSI after.
- **2026-12-23** (Aaron Buxbaum, #5522). "Process with SSI" does the same on MySSI, built before
  anyone has seen its student form; the certification date is left out.
