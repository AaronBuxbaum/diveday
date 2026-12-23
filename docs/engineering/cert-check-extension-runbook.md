# Cert-check extension runbook

How the DiveDay certification-check extension is validated: what is already proven without anyone
signing in to an agency, the session anyone with Chrome can run against the public lookups, the
session the first pilot shop's PADI Pro runs against DiveChek, how a pilot reports back, the exit
criteria for "beta", and publishing to the Chrome Web Store.

The extension carries words and decides nothing: it fills in the agency's own lookup form in the
staffer's browser and hands the answer's text back, and `judgeAgencyPage`
(`src/lib/certifications/agency-check/`) decides on the server. Decisions:
[H-20261008-cert-check-extension](../product/human-decisions/H-20261008-cert-check-extension.md) (the extension),
[H-20261008-padi-elearning-check](../product/human-decisions/H-20261008-padi-elearning-check.md) (PADI eLearning),
[H-20261014-padi-divechek](../product/human-decisions/H-20261014-padi-divechek.md) (PADI DiveChek and the beta switch).
Design: [ADR 20261008-cert-check-extension](../architecture/decisions/20261008-cert-check-extension.md).
The code and how to load it unpacked: [extension/README.md](../../extension/README.md). The research
this plan comes from: the no-pro plan of 2026-10-15 (#2259), which found no published PADI clause
against the check and could not read the Pros' Site's own terms.

## How a check works

The mechanics behind [ADR 20261008-cert-check-extension](../architecture/decisions/20261008-cert-check-extension.md), kept here so the decision reads in one screen. Change a mechanic here in the same change as its code.

### The extension and the app

- **A Manifest V3 extension, `extension/` at the repo root**, plain scripts with no build step and no dependencies. Chrome and Edge first. Beyond `scripting`, its one permission is `storage`, for the session-only note of which DiveDay tab opened an SSI lookup or an agency's student page, so closing it brings that tab back with the card's next step in view. It holds host permissions for exactly the agencies it checks (SSI, NAUI, SDI, GUE, CMAS, and the PADI Pros' Site on both its hosts, `pro.padi.com` and `pros.padi.com`). Its content script runs only on DiveDay's staff pages (`https://www.dive.day/shop/*`), and the service worker answers only the top frame of one. A localhost pattern is for local testing and is never published, because Chrome ignores the port in a match pattern.
- **The extension carries words and decides nothing.** On a request it opens the agency's lookup page in a tab of a minimized window the extension keeps for lookups, so a "Check all" never flashes tabs across the staffer's own window, fills the form by what each box says about itself (`extension/fill.js`), waits for the answer to settle, hands the page's text back and closes the tab. If a box the lookup needs is missing it submits nothing.
- **The app finds the extension by a marker**, `data-diveday-cert-check` on `<html>`, and talks to it with `window.postMessage`, which every browser's extensions share. `src/lib/certifications/cert-check-extension.ts` and `extension/protocol.js` are the two copies of the wire format, held together by a test.
- **Settings says whether this browser has it**, in Bookings, with an "Add to Chrome" link once the Chrome Web Store listing exists (`EXTENSION_STORE_URL`).
- **Minimum version.** `MIN_EXTENSION_VERSION` is the oldest copy the app talks to; an older marker is treated as no extension, so every check falls back to the agency's link, and Settings says "Update the extension: this browser has 1.2.0, DiveDay needs …", with how to update now. The extension answers a `hello` with its version, the agencies it checks (`agencies`, `elearning`) and those whose site Chrome keeps it off (`blocked`, from `chrome.permissions.contains`).

### The judge and what a check writes

- **The verdict is the server's.** `agencyCheckAction` reloads the card and the diver from the database and `judgeAgencyPage` (`src/lib/certifications/agency-check/`) reads the text as records: a line with the diver's first and last names in order or as "Last, First" (or two adjacent lines each one name label and the diver's own name with a few middle names or particles at most, "First name: Lena" over "Last name: Ortiz", labeled lines being paired top to bottom once so one record's family line never pairs with the next record's given line, and a pair beside a stray labeled name line refused), and the few lines after it up to the next line naming them again or a line that starts with the agency's own page furniture (`PAGE_FURNITURE_WORDS`: SDI's "Don't see your certification?" note, GUE's footer) or is a search control alone (`SEARCH_CONTROL_LINES`: "Manual Search", "Back to search"), whose words are never the diver's; a limiting word on the furniture's own line is still read. A labeled pair's record ends at the first line that is not a date, a rating's or card's words, a number or a record's own label, and is no record at all unless a rating's line carries a date or number: the search form echoed back under its labels, with a menu's level below, is not a result, though on DiveChek its birth date still counts toward several divers. A bare "not found" is not a no-record answer: a 404 or a moved form reads as `unreadable`. "Jr." straight after the diver's last name on the name line is a name suffix, unless a level follows it. A match's review note keeps only the diver's name, the certifications' words, dates, numbers and a record's own labels, on every line, so a neighbor's name inside the record's window is never kept. A record matches only when it also carries the birth date or card number the lookup was typed with (so a namesake is not certified, and the next row's level is not read as theirs), states the claimed level in that agency's own wording, and says nothing limiting (junior, referral, student, online, restricted, a try-dive, and on a public lookup a trainer's title). A birth date written all in numbers whose day and month are both 12 or under is read in the agency's own order only (`dates` in `AGENCY_CHECKS`), so a transposed date is another diver's. Short of a match the answer says which: `namesake` (someone by this name, never with this birth date or number; their words are never shown), `limited_card`, `level_unconfirmed`, `no_record`, `unreadable`. Divemaster and instructor cards are never checked (`isAgencyCheckableLevel`) and keep their link; a TDI card is checked on SDI's search, which lists both. A higher rung on the diver's own record matches a lower claim: Rescue is only issued over Open Water, so a page that shows only "Rescue Diver" certifies the Open Water card, as readiness clears a diver at or above the level required; only the agency's own level wording counts, never a card name or a trainer's title. A lower never matches a higher.
- **A match certifies the card with no second tap** (H-20261008-cert-check-extension), through the ordinary review: `status = verified`, the staffer whose browser ran the check as `reviewedByPersonId`, the agency's matching words as `reviewNote`, and `certifications.agency_checked_at` stamped. That stamp means **the staffer's browser reported a match**, not that the agency signed anything: it attests what Mark certified attests, with the same permission (see Consequences). A match on a pending card answers `certified`, on an imported card `confirmed`, and the staffer is told which. The check's own Undo takes all of it back, and takes back only a review a check made, on that diver. Anything short of a match writes nothing and puts the link back beside what the page showed.
- **A departure's "Check all"** (`runAgencyCheckQueue`, `src/lib/certifications/agency-check-queue.ts`) is only the one-card check, card after card, one in flight, with a pause between. One unreadable result is that diver's and is skipped; two unreadable results or unanswered requests in a row stop the run, and a signed-out agency stops it at once. The staffer can stop it, a re-run skips what the page already settled, and the page repaints once when the run ends. Each card keeps its own Undo, and there is none for the departure.
- **Scope.** Level cards that are pending or imported-awaiting-confirm. An unsighted self-declared level is looked up by name and birth date only (`declaredCardLookup`), at NAUI, SDI, TDI, CMAS and PADI; its typed number is kept only if the page shows it. With no agency, at GUE or at SSI it keeps the sighting form. Specialty and nitrox cards keep the link; a match may offer the page's other cards as pending ones, which its Undo takes back (layer 3, below). PADI is checked on DiveChek since [H-20261014-padi-divechek](../product/human-decisions/README.md) (below).

### SSI

SSI's lookup requires the user to attest ownership or authorization. Extension 1.6.0 opens SSI in the foreground and waits up to two minutes for the staffer to reveal the form by accepting SSI's terms, then fills the known name and birth date together only when all known fields are visible and no existing values conflict. Editing a field stops the fill; the staffer reviews the terms and submits. The extension never accepts the attestation, submits, reads the result or certifies from SSI, and Check all excludes SSI. Other agencies retain the automatic check below. Since no copy was ever published, the app requires the current version (1.10.0) for every check, and the server refuses SSI page text outright (`isJudgedAgency`), so nothing posted can certify an SSI card.

### PADI eLearning

- **What it checks.** A course student's PADI eLearning, from the session's roster, beside the materials tick of [20261008-course-learning-materials](../architecture/decisions/20261008-course-learning-materials.md). Only on a PADI course with materials, for a seat not yet ticked whose student has an email and a first and last name (`elearningCheckQuery`, `src/lib/training/elearning-check.ts`).
- **Where it looks.** The PADI Pros' Site (`https://pro.padi.com/`, `ELEARNING` in `extension/agencies.js`), searched by the student's email, in the staffer's own signed-in browser. The extension types the email only into a box that searches (by its type, a search landmark, or its words), never on a page with a visible password box or a sign-in, sign-up or account address, so the student's details never go into a login or invite form. It hands back only the student's own lines (`excerptAround`): each line carrying their email (an address read as the server reads one, so brackets and punctuation around it are not part of it), their name line just above it, and the lines under it that are a course, a status or a date, never more than six lines from the name line (the record the server reads from there), never a line with none of those (the next student's name), never a line carrying any other address, never past one, and never the line just above one unless it is a status alone ("Complete"), which is this student's; when no line carries the email, only the lines saying why (no result, a count, a sign-in), at most ten, none with an address. The rest of a signed-in PADI page is other students'. The address, the search box and the wording are a **best guess** (#2259): nobody has seen the real page yet.
- **The verdict is the server's**, as for cards. `elearningCheckAction` reloads the seat, student and course from the database, scoped by shop, and `judgeElearningPage` finds one record carrying the student's name and email, then a line naming this course (every title word, and no word of a different course, so Advanced, Junior or Tec never reads as the course they contain), then its status: complete or 100%, with nothing saying in progress, started, due, a lower percent or fewer parts than all. A status is read from the course line, or the line under it when that line is a status alone. A record ends at a second email address, so neither the next student's row nor a sibling's on a shared family email is read as this student's.
- **A finished course ticks the materials with no second tap**, through `recordCourseMaterialsDone`, stamped with the staffer whose browser ran the check. A seat already ticked is left exactly as it was, and the check's Undo takes back only a tick still stamped with the staffer who pressed it. Anything short of finished writes nothing and says what PADI's page showed. No new column: the toast carries PADI's words.

### Process with PADI

- **What it does.** On a course roster, a PADI card this session issued and nobody has marked sent gets "Process with PADI". The extension opens PADI's Student Management Portal (`PROCESSING.padi`, `extension/agencies.js`) in the staffer's own signed-in browser and fills the Add Student form with the student's name, birth date, email and certification date (the session's last day, or the day Certify was tapped if that came first). It presses nothing, reads nothing back and marks nothing sent: the staffer submits at PADI, and **Mark sent to PADI** has the focus when they close PADI's tab.
- **It leaves a box empty rather than guess.** It fills one form, once, and only when exactly one first-name and one last-name box show. A box already holding something else stops it, because that form is another person's. A date box that does not say its order stays empty.
- **When it is offered.** Behind the same "PADI checks (beta)" switch, and never for a seat whose diver is unconfirmed (`processingQuery`, `src/features/certifications/agency-processing.ts`).
- **Never tried on the live site.** The address is from [PADI's pros' blog](https://www.padi.com/za/en/pros-blog/new-padi-student-management-portal); the boxes' labels are a best guess (#2259). A student already on PADI's roster has no form to fill, so the staffer opens them by hand.

### Process with SSI

- **The same path as PADI's**, on an SSI card: MySSI (`PROCESSING.ssi`, `extension/agencies.js`) opens in the staffer's own signed-in browser, and the student's name, birth date and email are filled in. No certification date is sent, since nothing published says SSI's student form asks for one. It presses nothing, reads nothing back and marks nothing sent.
- **When it is offered.** Whenever the extension is here, as SSI's card check is, and never for a seat whose diver is unconfirmed.
- **Never tried on the live site.** The address is a page of SSI's own site; that the student form opens from it, and the boxes' labels, are guesses. A form on a page of its own is not filled until the address is corrected ([extension/README.md](../../extension/README.md)).

### PADI DiveChek

- **The per-shop switch.** Both PADI checks, DiveChek and eLearning, wait for the shop's own "PADI checks (beta)" in Settings, Features (`shops.padi_checks_enabled`, an optional feature of [20261005-optional-shop-features](../architecture/decisions/20261005-optional-shop-features.md)), on for a new shop; a shop whose Pros do not want the check turns it off. Off, a PADI card keeps its "(member sign-in)" link only: no "Check with PADI" on the diver record, a departure's Divers tab or Today, none counted in "Check all", no "Check eLearning with PADI" on a course roster, and the server refuses a check posted anyway (`agencyCheckOffered`, `src/lib/certifications/agency-check/`, read by every query that offers or accepts a check). An owner or manager turns it on; off, a staffer with the extension reads that PADI checks are off and who can turn them on, beside the link and beside a course roster's materials tick. A course's agency is free text, so "PADI" in any case is PADI (`foldText`). "Beta" comes off after a real match, no record, several-divers page, signed-out page, Junior or "Jr." card, PADI Scuba Diver card and a non-US Pro's date format have each been seen (H-20261014-padi-divechek).
- **What it checks.** A pending PADI level card, from the same places as every agency (the diver record, a departure's Divers tab, Today, a departure's "Check all"), when the diver has a first and last name and a birth date on file: DiveChek is searched by name and birth date (`AGENCY_CHECKS.padi`, `src/lib/certifications/agency-check/`). The button says "Check with PADI"; the fallback link keeps "(member sign-in)".
- **Where it looks.** DiveChek on the PADI Pros' Site, the host the eLearning check reads (`AGENCIES.padi` in `extension/agencies.js`, `checkUrl` in `src/features/certifications/agency-verification.ts`; the staffer's link is the same host's front door, so one sign-in serves the link, the check and eLearning), in the staffer's own signed-in browser. DiveDay never holds a PADI sign-in. The host is `pro.padi.com`, where PADI's own sign-in page, 2024 member brochure and member FAQ send pros. The extension may read both (`origins`), so a tab PADI sends from one to the other is still the signed-in site and not a `signed_out`. The path, the form and PADI's wording are a **best guess** to be tried with #2259; PADI's published instructions name DiveChek's button "Run Report", which the filler presses.
- **A signed-in page is held tighter** (`signIn` on the agency's spec). The filler finds every box and the button before typing anything. It types only into boxes that search: a search box, a search landmark, the box's own words, or a form's search button when every box in that form is one this lookup fills (a profile form with Search beside Save, or a Verify under a Phone box, is neither; a reset is never the search). A student's email goes only into a box that searches or says it is the student's, never a report's "Email a copy to". It types only on the page the lookup opened when its address names one (DiveChek's `/divechek`, trailing slash and case aside, on either PADI host). It refuses a sign-in, sign-up, account or profile address (`SIGN_IN_PATH`, spelled once in `extension/protocol.js`), any page with a visible password box or an email box that does not search, and presses only the search's own button (Search, Find, Look up, Check, Chek, Verify or Run Report, as whole words), never another of the page's, never a reset and never a bare submit of the form. A box or button inside a hidden block is not on the page. The service worker answers `signed_out`, a fixed code, when PADI shows its sign-in (a password box, a sign-in address, or another host it may not read), before the search and again once the answer settles, so a session that lapses between the form and its answer never reads as a result. Every lookup, public or signed in, is filled and read only on its own site (`origins`, or its address's host): a public lookup sent to PADI's Pros' Site is refused, and any page on a signed-in host hands back only the diver's lines. A signed-in page hands back only the lines naming the diver (a name split over two adjacent labelled lines, "First name: Lena" over "Last name: Ortiz" in either order, counts as one, read exactly as the judge reads one, so a second diver laid out that way still reaches the judge) and the lines under each as far as the server reads that record (`DIVECHEK_RECORD`, the judge's own words, copied into `extension/protocol.js` and held equal by a test), so a neighbour's name or birth date under the diver's record never leaves the browser, with a gap line between lines that were not neighbors, so no record or labelled pair runs across lines the page kept apart; every other line comes back only as its words saying why or how many (no result, "2 divers found", a sign-in), each once.
- **The verdict is the server's, narrower than for a public page.** `judgeAgencyPage` certifies only **one diver**: DiveChek may list a row per certification, so records naming the diver are grouped by the birth date each carries, and rows sharing the typed birth date are one diver's cards. Two birth dates under the name, or a line saying "2 divers" or more, answer `several_records`; "3 results" or "3 records" does not, being possibly one diver's cards. A record ends at the first line that could be someone else's: a line naming the diver again, a line with neither a digit nor a rating's words (another diver's bare name), or a line with a date that is not the birth date and no rating's words (another diver's name and birth date), and never more than four lines under the name. Its birth date sits on the name line or the line under it, before the level; when the card has a number on file the record carries it too, though the number is never typed into DiveChek. PADI's own words for the level match (Open Water Diver, Advanced Open Water Diver, Rescue Diver; "Scuba Diver" never does). An instructor named on the row is the trainer who certified the card, not a limit. **"Junior <level>"** is the level for a diver 15 or older on the day of the check, read from the clock on the earliest calendar day anywhere, because PADI's junior ratings become the full rating at 15; under 15 it answers `junior_under_15` ("PADI shows a Junior card. Under 15, record it by hand."), and a bare "Junior" is a limit at any age. PADI's short "Jr." reads as "Junior". A namesake with another birth date answers `namesake` and none of their words come back. After a match, the other cards offered (layer 3) come only from records carrying the checked card's PADI number when it has one: a same-name, same-birth-date record under another number may be another diver's.
- **Signed out.** The staffer reads "Sign in to the PADI Pros' Site first, then check again", on DiveChek and on the eLearning check alike, never "Couldn't read PADI's page", and nothing is sent to the server. A "Check all" stops on it at once, naming the diver it stopped at, because it is the agency's state and not one diver's: every PADI card after it would meet the same sign-in.
- **Terms.** DiveChek is a PADI member benefit, and PADI may read an extension filling its search as automated use. No published PADI clause found forbids it, but the Pros' Site's own terms sit behind the sign-in and have not been read. H-20261014-padi-divechek records that this was weighed, the call to build it pending a read of those terms and a real-page test, and the switch that holds it off by default until then.

### Other cards on the agency's page

- **What it offers.** After a match the same page often lists the diver's other ratings. `agencyListedCards` (`src/lib/certifications/agency-check/`) reads them, and the staffer sees "PADI also shows these certifications. Add them? Each waits for Mark certified." with one tick per certification, all ticked. Nitrox and the specialties a site or trip can require (`dive_specialty`), never levels: a level card's number is the agency's number for the diver, unique per agency at a shop, so a second level card cannot sit beside the one just checked, and a higher rating stays the staffer's to record.
- **Only this diver's lines.** Offers come only after a `match`, and only from the records the judge itself read as this diver's (the same window, name, birth date and card number rules), never a limited or junior one. A record is read only as far as every line is explained: the name line, the birth date, and lines made of a certification's name in that agency's words, dates, numbers, the card number on file and a few words such as "issued" (`RECORD_LINE_WORDS`). A recreational certification DiveDay holds no kind for, in that agency's words (`PASS_OVER_WORDING`: Perfect Buoyancy, Adventure Diver, Underwater Navigator, Skin Diver and the like), explains its line and offers nothing, so the cards under it are still read. The first line with any other word ends the record, so a neighbour's bare name, a neighbour's name beside a rating, another birth date on a line naming no certification, "Tec Deep Diver" or "Deep Diver Specialty Instructor" stops the reading there. On DiveChek a row may name the instructor after the certification's date, so a line is read up to the trainer's word; a trainer's word straight after a certification's name is a professional rating and ends the record. A certification's own name is never a limit: SSI's "Night & Limited Visibility Diving" does not make the record a limited one.
- **A closed table per agency** (`LISTED_CARD_WORDING`): PADI's "Enriched Air Diver" (and "Deep Diver Specialty", the name with PADI's trailing word), SSI's "Enriched Air Nitrox" and "Night & Limited Visibility Diving", NAUI's "Wreck Diver (External Survey)" but never "Wreck Penetration", SDI's "Computer Nitrox Diver", and so on. Wording that is not in it is ignored, not guessed. GUE issues no nitrox card: its Recreational Diver 1 bundles enriched air, so that line offers nitrox (`BUNDLED_NITROX`), on the level card's own number, as the glossary's **Bundled nitrox** says. A kind the diver already has on file, in any state and from any agency, is never offered, except a diver's own unsighted nitrox self-declaration: a join form's tick names no agency and no number, so the card the page lists replaces it, and adding it archives the claim, as any card the shop holds outranks the diver's word.
- **The number, per agency** (`AGENCY_CHECKS[agency].numbersTheDiver`). PADI, SSI, NAUI and GUE give the diver one number every card carries, so a listed card borrows the checked card's number and its confirm is the ordinary one-tap **Mark certified**. SDI and CMAS number each card: a listed card takes the number printed on its own line when the line lists that one card and shows exactly one number that is neither a date nor the checked card's; otherwise it is filed with no number, and its confirm is the card sighting, which asks for the agency and number off the card (`needsCardSighting`). The schema allows a numberless row only while it is pending, as it does a self-declaration and a shop-issued card. A confirmed listed card at those two agencies has no status-flip Undo: its number may have been typed off the card, and a revert cannot tell (`unreviewedCardState`).
- **Pending, stamped, with the agency's words.** Ticked certifications land `pending`, the agency's words (this diver's record lines) as the review note, stamped with the level card whose check listed them (`listed_from_certification_id` on `nitrox_certifications` and `specialty_certifications`). They are never certified by the check: nitrox authorizes a fill and a specialty opens a site. The stamp is the card's provenance: the row says "Listed on PADI's page." by it, before and after the confirm, so a later reader can tell the agency's words from a staffer's. A confirm that brings no note keeps the agency's words, and so does the Undo of that confirm, because the note was never the review's. The record's name line is cut to the diver's name as matched, the certifications' names, dates and numbers, so an instructor or dive centre named on it is never kept; a match's own review note is cut the same way.
- **The check's Undo takes them back.** Undoing the check (`undoAgencyCheck`) puts the level card back and, in the same transaction, archives every card its page listed that is still pending. A listed card a staffer has since certified is theirs and stays. A self-declaration a listed nitrox card retired stays retired: the shop can record the diver's word again, and a claim that resurfaced on its own would read as something somebody said twice.
- **The server believes the page text and the ticks, nothing else.** `addAgencyListedCardsAction` reads the matched card again (this shop, this diver, certified by an agency check, so not a card certified by hand or one whose check was undone), judges the posted page again and requires a match, derives the offer again, and files only if every tick names a kind that offer holds. A forged tick files nothing; a repeated or replayed one files nothing while the card it filed is on file, and once that card is deleted a replay of the same page and ticks offers it again, as the check itself would. The write locks the diver, reads the matched card again under a share lock (so an Undo between the offer and the tick either waits for it, and then archives what it filed, or leaves nothing to file), and re-reads what is on file, so two posts of one offer file it once.
- **Where it shows.** Under the certified card on the diver record. Under the diver's row on a departure's Divers tab, and after a "Check all" has finished, never during it: the run is not interrupted, and each row offers its own afterwards. On Today under the Needs you list, naming the diver with a link to their record, because the row leaves with the card it was about. The page text stays in the staffer's browser while the offer waits for a tick, and is dropped once the cards are filed or the page is left.
- **A pending nitrox or specialty card has its own button**. `nitrox_certifications` and `specialty_certifications` carry a nullable `agency_checked_at`, the twin of the level card's, so the check's Undo can tell an agency-checked review from a staffer's and put the card back (`reverseNitroxReview`, `reverseSpecialtyReview`; the one-tap Undo refuses an agency-checked card with `agency_checked`). The column is in the export bundle. `judgeAgencyListedCard` (`src/lib/certifications/agency-check/`) is the judge: the same page and diver rules as the level check, then a line of the diver's own record in the closed per-agency wording for the card's kind (`LISTED_CARD_WORDING`), read by the same line scan as the offer (`listedOnRecord`), and the card's own number on that record. It never certifies from a level card's match alone, and an agency whose table lists no such kind answers `level_unconfirmed` and writes nothing. A card that needs the card in hand is not checkable (`needsCardSighting`: a diver's own tick, a card this shop's instructor issued, a card an earlier check listed with no number), nor one with no number of its own; the list and the action share one rule (`checkableListedQuery`, `src/features/certifications/agency-check.ts`). `agencyCheckAction` takes the table in `cardType` (absent for a level card); the buttons read "Check Nitrox with SSI", so a diver's two cards at one agency never wear the same words. It is offered on the diver record and a departure's Divers tab (and its "Check all"), not on Today's "certification pending" row, which names a level card. A match offers no further cards and files none: the page's other cards are a level card's to offer.
- **Known gap.** The real pages are still to be seen (#2259 for PADI); the wording, pass-over and per-card number rules are the agencies' published names, not their pages.

### When a check cannot finish

- **A page-shape report, never the page.** When a check ends short of the page's text on the lookup's own site (its form could not be filled, its answer never settled, or a captcha stands in the way), the extension hands back the page's **shape** (`describePageShape`, `extension/shape.js`) beside a fixed reason: the path without its query string, the title, the top three heading levels, each box's tag, type and label words, each button's words, counts of forms and frames, and whether a password box or a captcha is there. Every text is cut to a fixed vocabulary of form words (`PAGE_SHAPE_WORDS`, in `extension/protocol.js` and `src/lib/certifications/page-shape.ts`, held equal by a test); every other word becomes "_", a digit is never a word, and the diver's own names are always "_". So no name, date or number on the page can leave it: the report can say "first name", "date of birth", "run report", never who. No value, table cell, paragraph or result row is read. A lookup sent to another site is not read at all, not even its shape. Capped at 4 KB.
- **The server logs it, and trusts none of it.** The browser posts the agency, the reason, the extension's version and the shape to `reportAgencyCheckPageAction`, which parses it again (`parsePageShape`: closed keys, closed types, bounded lists, every word in the vocabulary, or nothing is logged) and writes one structured line, `agency_check.page_shape`, with the shop's id and no person. It is never rendered. A signed-out PADI check sends nothing: that is the staffer's sign-in, not the page. At most 30 a staffer and 120 a shop an hour are logged (`RATE_LIMITS.agencyCheckReportByPerson`, `agencyCheckReportByShop`); past that a report is dropped unread. The report is fire and forget and may never arrive, so no sentence says DiveDay was told.
- **Two more fixed reasons, each with its sentence.** `captcha`: a captcha that has drawn its box (a captcha frame on the page, never an empty widget, a hidden frame or reCAPTCHA's invisible badge) on the lookup's own form, found by the filler before anything is typed (`missing: ["captcha"]`); a captcha elsewhere on the page, on a newsletter's form, stops nothing. A page with no box at all (a challenge in front of it) is waited for to the deadline, and is `captcha` then if a captcha is on it. On the settled answer, a captcha anywhere withholds the text only when the text neither names the diver nor says it found nobody. "SSI is asking if you're human. Check on its page." `page_changed`: the lookup page loaded on its own site, has a box to type into, and the filler found no box or button where it expects one after five tries; a page with no box yet is never changed, only `timeout` at the deadline. "SSI's page has changed. Check on its page." `unsupported` (this copy does not check the agency) now has its own sentence too: "This copy of the extension doesn't check SSI. Update it." Each puts the agency's link in the button's place, on the diver record as on a row, and writes nothing. To a "Check all" each is the agency's state, not one diver's: that agency's other cards are left unsent (`leavesAgencyCards`), the other agencies' go on, and the run's last line names the agency ("Left SSI's other certifications for you"). `fill_failed` remains for a page the extension could not script or a lookup sent off its site.
- **Card checks readiness**, Settings, Card checks (owners and managers), not drawn on a phone. When Settings loads, the row asks `hello` and, with the shop's PADI switch on, whether an open PADI Pros' Site tab is signed in (read with `pageAsksToSignIn` alone: no tab opened, nothing typed or searched, one word back), and states one line: "Ready for SSI, NAUI, SDI, TDI, GUE, CMAS · PADI: signed in". Anything short of ready gets its one step under it: add the extension, update it, turn its site access on for an agency, or sign in to PADI. Its **Details** keep the step view: a **dry run** for each public agency, in which the service worker opens `sample.html` (a page the extension carries) in its lookup window, the real `fill.js` fills a form shaped by that agency's `fields` with a made-up diver, the form stops the submit, and the page reports whether every box was found, typed as the agency wants and the search pressed (CMAS's sample holds both its searches, each with its own button, and is tried by code and by names and birth date); PADI has no dry run, because its filler types only on DiveChek's own address. With no answer to `hello`, nothing more is sent. **Send to DiveDay** posts the outcome to a server action that logs one `cert_check.try_report` line: versions, each step's outcome and host access, the browser's user agent, the shop off the session, and nothing about a diver or a staffer.
- **The browser stopped it.** Chrome's site access answers `no_access`, and a page still talking to an updated or removed copy answers `extension_reloaded` at once instead of waiting out the timeout.
- **A name the page did not find.** A name of three or more words is tried once more with the rest of the name as the family name, and the staffer can type another spelling, which the server judges as typed (the birth date or number on file still has to be on the record).
- **Every verdict is kept.** Every judged check logs `agency_check.verdict` (agency, verdict code, extension version, shop), and a card keeps its last verdict short of a match (`cards.agency_check_verdict`, with when and who) so it survives a reload and a "Check all" passes over it for a day.

## Proven without any agency sign-in

Each row is a claim and what holds it. All of them run in CI.

| Claim | Proven by |
| --- | --- |
| The manifest asks only for the agencies' lookup hosts, and its content script runs only on `https://www.dive.day/shop/*` | `src/lib/certifications/cert-check-extension.test.ts` |
| The filler finds each agency's boxes by what they say about themselves, types nothing until every box and the search's own button are found, and presses only that button | `src/lib/certifications/cert-check-extension-fill.test.ts` |
| On a signed-in page it refuses a sign-in, sign-up or account address, a password box, an email box that does not search, another host; it answers `signed_out` | `src/lib/certifications/cert-check-extension-fill.test.ts`, `e2e/agency-check-extension.spec.ts` (the real extension in a real Chromium, against stand-in agency pages on the agencies' own host names) |
| On DiveChek it hands back only the diver's records, from the line naming them (on one line or over two labeled lines, paired as the judge pairs them) to the line where the judge ends the record, read with the judge's own words (`DIVECHEK_RECORD`, held equal in `extension/protocol.js`), with a gap line between lines that were not neighbors; every other line comes back only as its words saying why or how many | `excerptAroundName` in `src/lib/certifications/cert-check-extension-excerpt.test.ts` |
| The judge's rules: name, birth date or number, the agency's own level words, limiting words, one diver on DiveChek, namesakes, transposed dates | `src/lib/certifications/agency-check.test.ts`, `src/lib/certifications/agency-check-shapes.test.ts` (split names paired top to bottom, a search echoed back, page furniture and search controls, "Jr." as a name suffix, the evidence cut to the record's own words) |
| No match without this diver's record, never beside a second DiveChek diver, no other diver's words or namesake's birth date in the evidence (candidates sharing the first or last name, laid out over labeled lines included), unrelated rows and trailing noise change nothing, the excerpt judges as the page does | `src/lib/certifications/agency-check.fuzz.test.ts` (seeded; a failure prints its seed) |
| NAUI, SDI, CMAS and GUE's own page furniture (menus naming levels, notes, footers) never decides a verdict | `src/lib/certifications/agency-check.fixtures.test.ts`, fixtures in `src/test/substrate-fixtures/lib/__fixtures__/agency-pages.ts` |
| A check's Undo takes back only what that check wrote; the other cards a page lists are offered, never certified | `src/lib/certifications/agency-check.test.ts`, `e2e/agency-check-listed.spec.ts` |
| "Check all" pauses between cards, skips one unreadable diver, stops at two in a row or at a sign-in | `src/lib/certifications/agency-check-queue.test.ts` |
| Both PADI checks are off unless the shop turns on "PADI checks (beta)", and the server refuses a check posted anyway | `src/lib/certifications/agency-check-offered.test.ts`, `e2e/agency-check-padi.spec.ts` |
| The page-shape report a failed check sends (logged as `agency_check.page_shape`) carries structure only: labels, button words and headings, no diver's name, nothing typed, no query string, no result line | the report's own unit tests and the real-Chromium e2e |
| The zip holds exactly the files the manifest names (its service worker and the scripts that imports, its content scripts, its icons, and the pages it opens with what they load), never a symlink; a host the extension does not look up, a content script beyond `https://www.dive.day/shop/*`, a localhost match or a version mismatch is refused | `scripts/pack-extension.test.mjs` |

To run the real-extension e2e locally: `pnpm e2e:build`, then
`pnpm e2e:run e2e/agency-check-extension.spec.ts --reporter=line` with the full Chromium
(`pnpm exec playwright install chromium`; the headless shell cannot load an extension).

## Only a real page can prove

- **PADI DiveChek and eLearning:** the path from the Pros' Site to DiveChek, the boxes' labels, the
  search button's words (PADI's published instructions say "Run Report"), the result's layout (one
  row per card, or one name over several), whether the card number shows, how "Junior" is written,
  the date format a Pro outside the US sees, where a signed-out tab lands, and the Pros' Site terms.
- **Process with PADI:** the student portal's address when signed in, whether Add Student is a form
  on the page or a window from another site, its boxes' labels, and its date order.
- **Process with SSI:** the address of MySSI's student form when signed in, whether it is a page of
  its own, its boxes' labels, and its date order.
- **Every agency:** the result's layout, and whether a real match reads as one.
- **SDI:** its no-result wording, which only a person's browser gets to see.
- **SSI:** verify the manual handoff in Chrome: the foreground page has the known name and birth
  date, its authorization checkbox remains untouched, no search is submitted, and the tab remains
  open. The staffer completes the lookup. The extension does not read the result.

## Session 0: the public agencies, by anyone with Chrome

Needs nobody else and no sign-in. Aaron can run it today.

1. Load the extension unpacked ([extension/README.md](../../extension/README.md), "Try it locally"),
   in a browser that is **not** signed in to the PADI Pros' Site.
2. In DiveDay, open Settings, Bookings, on a computer (a phone does not draw the row). The
   **Card checks** row works out its line when the page loads: "Ready for SSI, NAUI, SDI, TDI, GUE,
   CMAS · PADI: signed out" (or "Not added", or "Update the extension: this browser has …"). An
   agency whose site Chrome keeps the extension off drops out of "Ready for" and gets its own line
   under it, "Chrome keeps the extension off NAUI’s site…": turn site access back on in the
   extension's Details. Open **Details** in that row and press **Run the checks**. Its steps,
   **Sample lookups** and **PADI Pros’ Site**, each say "Passed", "Failed" or "Not in this copy".
   The sample lookups fill the extension's own sample page for each agency with a made-up diver.
   Here, not signed in to PADI, the PADI Pros’ Site step says "Signed out" or "No PADI tab open".
3. In the demo shop, on a made-up diver with a pending card at NAUI, SDI, GUE and CMAS in turn,
   press the card's check button ("Check with NAUI", "Search the CMAS portal"). Expected: "no
   record" on each. A page that has moved says "NAUI’s page has changed. Check on its page.": its
   shape is logged as `agency_check.page_shape`, at most 30 a staffer and 120 a shop an hour.
4. Press **Send to DiveDay**. One `cert_check.try_report` log line carries versions and each
   step's outcome and reason, with the shop off the session; no diver is in it.

## Weekly canary

Every Tuesday `.github/workflows/agency-canary.yml` runs Session 0's third step without a person:
`pnpm exec tsx scripts/agency-canary.ts` loads `extension/` as published in a full Chromium and
checks one made-up diver at NAUI, SDI, GUE and CMAS, once each. It fails, and opens one `ci-red`
issue, when an agency answers anything but `no_record`, or when its form (address, boxes, a password
box or a captcha) is not the one in `scripts/agency-canary-forms.json`. `--agency naui` runs one.

SDI's site answers an automated browser's search with a bot check. The canary leaves it alone, says
so in its log, and still compares SDI's form. The no-result wording seen live: NAUI's "No record was
found.", CMAS's "No Results Found".

## Before the PADI session

- [ ] The extension the pilot installs is at or above DiveDay's minimum version (Settings shows
      it).
- [ ] An owner or manager has turned on **PADI checks (beta)**: Settings, Features.
- [ ] A consenting test subject: Aaron's own PADI card if he has one, or a volunteer's, with a
      pending PADI level card and a birth date on DiveDay. No other diver's record goes on a
      screen-share or into a report.
- [ ] The staffer is a renewed PADI member (DiveChek is a renewed-Pro benefit) and runs everything
      in their own browser. **Nobody shares a PADI sign-in**, with DiveDay or anyone: the license
      is the member's and is not transferable.
- [ ] Session 0 has passed, so a failure in this session is PADI's and not the extension's.

## The PADI session: 30 minutes with the first pilot shop's Pro

A screen-share, or the pilot alone with the Card checks row's **Details**: its steps are this session's script.

| Step | Expected | If not |
| --- | --- | --- |
| 1. Extension present and current | Settings, Card checks: "Ready for SSI, NAUI, SDI, TDI, GUE, CMAS · PADI: …" | "Not added" or "Update the extension: this browser has …": reinstall from the store link in Settings |
| 2. A public agency, no record | `no_record` | Session 0 was skipped; run it |
| 3. PADI, signed out | Card checks: "PADI: signed out", with "Open the Pros’ Site"; a card's check: "Sign in to the PADI Pros’ Site first, then check again." | The page report names the host and path PADI sent the tab to: `SIGN_IN_PATH` in `extension/protocol.js`, or `PADI_ORIGINS` and the manifest's hosts in `extension/agencies.js` |
| 4. PADI, signed in, **dry run** on the test subject's card | "Would mark certified: …" and nothing written | [Reading a report](#reading-a-report) |
| 5. A common name, if the Pro knows one | "PADI lists more than one diver by this name." and nothing certified | [Reading a report](#reading-a-report) |
| 6. The first real check on the test subject, then its Undo | Certified, then back to pending | [Reading a report](#reading-a-report) |
| 7. The same for PADI eLearning on a student whose course is finished | Materials ticked, then Undo | `ELEARNING.padi` in `extension/agencies.js`, `PATTERNS.email` in `fill.js`, `judgeElearningPage` |
| 8. Process with PADI on a test student certified on a course session: choose Add Student, look, **do not submit** | Name, birth date, email and certification date filled in, or left empty where the box does not say its date order | `PROCESSING.padi` in `extension/agencies.js`, `PADI_STUDENT_LABELS` beside it |

Then ask the Pro to open the Pros' Site's terms (its footer or terms link, while signed in) and
paste the text. What to paste back, all into #2259 (the steps' outcomes arrive with **Send to DiveDay**): the address bar at each
step, and the terms text. **Never a HAR file**: it carries the session's cookies and other divers'
rows.

What to send the pilot shop beforehand (one paragraph, to paste):

Thanks for testing DiveDay’s PADI check with us. It takes about 30 minutes in your own browser, signed in to the PADI Pros’ Site as you normally are; nobody from DiveDay needs your PADI sign-in, ever. Please have one PADI diver who has agreed to be the test subject (a pending PADI card and their birth date on DiveDay), open Settings, Bookings, Card checks, Details, and press Run the checks. At the end press Send to DiveDay, and send us the text of the Pros’ Site terms page. Please do not send a browser network export (HAR): it holds your session and other divers’ details.

## Reading a report

| What it says | What it means | Where the fix goes (test first) |
| --- | --- | --- |
| `fill_failed`, boxes named | A box the lookup needs was not found by its label, name or placeholder | `PATTERNS` in `extension/fill.js`; `cert-check-extension-fill.test.ts` |
| `fill_failed`, no button | The search's own button says something else | `BUTTON_SEARCH` in `extension/fill.js` |
| `signed_out` while signed in | PADI sent the tab to a host or path the extension treats as a sign-in | `PADI_ORIGINS` in `extension/agencies.js`, `SIGN_IN_PATH` in `extension/protocol.js` |
| `captcha`: "SSI is asking if you’re human. Check on its page." | The agency asks for a person on its lookup's own form (a captcha elsewhere on the page stops nothing) | Nothing to fix: the link stays beside the card |
| `page_changed`: "SDI’s page has changed. Check on its page." | The page's boxes are not where they were | The `agency_check.page_shape` log line's shape against the agency's entry in `extension/agencies.js`; past 30 a staffer or 120 a shop an hour a report is dropped unread, so a quiet log is not proof |
| Card checks: "Chrome keeps the extension off SDI’s site…", or "PADI: not allowed" | Site access for the agency's host was withheld in the extension's Details | Nothing to fix: turn site access back on |
| `unreadable` on a page that said no | Its no-result words are new | `NO_RECORD_WORDS` in `src/lib/certifications/agency-check/`, a fixture in `src/test/substrate-fixtures/lib/__fixtures__/agency-pages.ts` |
| `level_unconfirmed` on a card the page shows | The agency's words for the level differ | `LEVEL_WORDING` in `src/lib/certifications/agency-check/` |
| `no_record` or `namesake` for a diver the agency holds, after a search with the right name | The birth date was typed in the order the form does not take | `dateFormat` for that agency in `extension/agencies.js` |
| `namesake` on the right diver | The page writes the birth date in the other order | `dates` for that agency in `AGENCY_CHECKS` |
| `limited_card`, the limiting word is the agency's own page text (a note, a footer link, a search control) | The furniture is new | `PAGE_FURNITURE_WORDS` (read at the start of a line) or `SEARCH_CONTROL_LINES` (a whole line) in `src/lib/certifications/agency-check/`, with a fixture of the page |
| `limited_card`, a trainer's title on a public lookup's record | Designed: whose rating is whose is a person's call | Nothing: leave it |

A wrong verdict is fixed in the judge with the page's own shape as a new case: only the test
subject's lines, never another diver's, in `src/lib/certifications/agency-check-shapes.test.ts` or as a fixture.

## After the session: the exits from beta

Paste the terms clause into [H-20261014-padi-divechek](../product/human-decisions/H-20261014-padi-divechek.md). Two exits,
held apart (H-20261014-padi-divechek, confirmed by Aaron Buxbaum on 2026-10-15):

- **"Beta" comes off** only after each of these has been seen on PADI's real pages: a match, a no
  record, a several-divers page, a signed-out page, a Junior (or "Jr.") card, a diver whose name
  ends in "Jr." read as their name and not a Junior card, a PADI Scuba Diver card, and the date
  format of a page read by a Pro outside the US.
- **The default turned on** on 2026-10-23: Aaron Buxbaum made the product owner's call before the
  Pros' Site terms were read (H-20261014-padi-divechek). If the terms rule the check out, `padi` comes out of
  `AGENCY_CHECKS` and `extension/agencies.js`, and a PADI card keeps its "(member sign-in)" link.

PADI has no public API; Dive Shop 360 has a private, PADI-approved integration that makes PADI
certifications searchable. Asking PADI for the same, or for a written OK on this pattern, runs in
parallel and is not waited on.

## Publishing

Chrome Web Store publishing is Aaron's (#2253). What is ready:

- **The listing:** [extension/store/listing.md](../../extension/store/listing.md): name, summary,
  description, single purpose, a justification per permission and host, the data-use answers.
- **The privacy URL:** `https://dive.day/privacy#extension`, the "certification-check extension"
  section of `/privacy`, in English and Spanish.
- **The zip:** `node scripts/pack-extension.mjs` writes `dist/diveday-cert-check-<version>.zip`
  (`--out <dir>` to put it elsewhere). It packs only the files the manifest names and what they load
  (`background.js` and its `importScripts`, the content scripts, the icons, `sample.html` and its
  scripts), and refuses a symlink, a file the manifest names that is missing, a host permission
  for a site the extension does not look up, a content script beyond `https://www.dive.day/shop/*`
  (`<all_urls>`, `https://*/*` and `file://` included), a localhost or plain-http match, or a
  `manifest.json` version that `protocol.js` does not announce. Edge Add-ons takes the same zip.

Still missing before an upload: the screenshots below. The store's 128×128 icon is
`extension/icons/icon-128.png`, the one `manifest.json` names.

The human steps, in order:

1. Register DiveDay's Chrome Web Store developer account (a one-time fee) under the address that
   should own the listing.
2. Bump `version` in `manifest.json` and `VERSION` in `protocol.js` together, then run the pack
   script.
3. New item, upload the zip, paste each field from the listing, upload the icon and screenshots,
   set visibility to **Unlisted** until
   [the first exit from beta](#after-the-session-the-exits-from-beta), and submit for review.
4. Once published, put the listing's address in `EXTENSION_STORE_URL`
   (`src/lib/certifications/cert-check-extension.ts`). Settings then shows "Add to Chrome".

### Store screenshots

The store wants 1280×800 images. They are taken by hand, from the demo shop, whose divers are made
up: no real diver may appear.

1. `pnpm dev`, and load the extension unpacked with `http://localhost/shop/*` added to the content
   script's matches (never published; the pack script refuses it), in a browser that is **not**
   signed in to PADI: the demo shop has PADI checks on.
2. Set the window to 1280×800 (DevTools, device toolbar, Responsive, 1280 × 800, zoom 100%).
3. Capture, with DevTools' "Capture screenshot": Settings, Bookings, saying the
   extension is added; a diver record with a pending NAUI card and its "Check with NAUI" button; the
   same card after the check, "Marked certified" with its Undo; and the other cards the page lists,
   offered under it. SSI is never marked certified by the extension (it only fills SSI's form), so
   its card is not a screenshot.
4. Save them as `extension/store/screenshot-<n>.png` (left out of the zip).

The real-Chromium e2e already drives these surfaces against stand-in agency pages; a scripted
capture can come from it once the guided test page settles.
