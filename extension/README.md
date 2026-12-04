# DiveDay certification check (browser extension)

Opens a prefilled SSI form for the staffer to complete when they press "Check with SSI" on a diver's record, a departure's Divers tab or Today. It never accepts SSI's terms, submits the form or reads the result. Other supported agencies are checked automatically in the staffer's browser. A PADI card is checked on DiveChek, on the PADI Pros' Site the staffer is signed in to. It also checks a course student's PADI eLearning on the PADI Pros' Site when a staffer presses "Check eLearning with PADI" on a course roster. Both PADI checks are a per-shop switch, "PADI checks (beta)" on Settings, Features, on for every shop unless an owner or manager turns it off. With it off a PADI card keeps its "(member sign-in)" link. A demo shop on a real deployment starts with PADI checks off (`demoPadiChecks` in `src/lib/runtime-mode.ts`), so a front-desk computer signed in to the real PADI Pros' Site never has the demo's made-up divers typed into DiveChek; local runs and the e2e fleet keep them on. Decisions: H-20261008-cert-check-extension, H-20261008-padi-elearning-check, H-20261014-padi-divechek. Design: [ADR 20261008-cert-check-extension](../docs/architecture/decisions/20261008-cert-check-extension.md).

For automatic checks the extension fills in the agency's form and hands the page's text to DiveDay, where `src/lib/agency-check.ts` decides whether the card is certified. SSI is manual and never returns a result. Its fields appear after the staffer accepts SSI's terms; the extension waits up to two minutes for every known field, and fills nothing if existing values conflict or the staffer edits the form first.

## Files

- `manifest.json`: Manifest V3. Host permissions are the agencies' lookup sites only, PADI's two Pros' Site hosts (`pro.padi.com` and `pros.padi.com`) among them; the content script runs only on DiveDay's staff pages, `https://www.dive.day/shop/*`.
- `protocol.js`: the wire format, the version, and `PAGE_SHAPE_WORDS`, the only words a page-shape report may carry. The app's copies are `src/lib/cert-check-extension.ts` and `src/lib/page-shape.ts`. The app talks only to a copy at or above `MIN_EXTENSION_VERSION` there; an older one gets the agency's link and Settings says to update.
- `agencies.js`: the lookup page for each agency, which must match `src/features/certifications/agency-verification.ts`, and the eLearning page for each agency it reads (`ELEARNING`, PADI only). PADI opens on `pro.padi.com`, where PADI's own pages send pros, and `origins` lists both PADI hosts, so a tab sent from one to the other is still the signed-in site.
- `fill.js`: fills SSI names and a known birth date without submitting, and finds each other agency's box by its name, label or placeholder and the button that sends them, and types nothing until all are found. On a page behind the shop's sign-in (`signIn` in `agencies.js`, PADI) it fills only boxes that search (a search box or landmark, the box's own words, or a form's search button when the form holds no box the lookup does not fill), only on the page the lookup opened when its address names one (DiveChek's `/divechek`), a student's email only into a box that searches or says it is the student's, never on a sign-in, sign-up, account or profile address (`SIGN_IN_PATH` in `protocol.js`) or a page with a password box or an email box that does not search, and presses only the search's own button (Search, Find, Look up, Check, Chek, Verify, or DiveChek's "Run Report"), never a reset and never a bare submit. A box or button inside a hidden block is not on the page. On CMAS's portal, which has a "Search by code" and a "Manual Search", it presses the first search button after the boxes it filled, in the nearest block around them: the code's for a card number, Manual Search for names and birth date, never a date picker's toggle.
- `background.js`: opens SSI in a foreground tab and leaves it open without reading its result; for other agencies it opens the page in a background tab, runs `fill.js`, reads the answer once three reads a second apart agree, closes the tab. Every lookup is filled and read only on its own site (`origins`, or its address's host). For a signed-in page it answers `signed_out` when PADI shows its sign-in or sends the tab to a host outside the spec's `origins`, before the search and again once the answer settles (`pageAsksToSignIn` in `fill.js`), and hands back only the lines about the diver or student searched for: for a student, the lines carrying their email, their name line above, and the course, status and date lines under it, up to six from the name line, never a line with another address or the one just above it (unless it is a status alone), or only the lines saying why; for a diver, each line naming them (or a name split over two adjacent labelled lines, "First name: Lena" over "Last name: Ortiz", either order, Spanish labels too, labelled lines paired top to bottom so one record's last name never pairs with the next record's first, read exactly as the judge's `splitNamesOf` reads them) and the four under it (`RECORD_LINES` in `src/lib/agency-check.ts`), with a gap line between lines that were not neighbors, or, when none does, only the lines saying why, at most ten.
  A check that ends short of a page's text on the lookup's own site says why with a fixed reason: `captcha` (a captcha box on the lookup's own form, where nothing is typed, or on an answer that neither names the diver nor finds nobody, whose text is not handed back), `page_changed` (a form, but no box or button where the lookup expects one), `timeout` (no box at all by the deadline: a page with no form yet is waited for, never read as changed) or `fill_failed`, with the page's shape beside it. It answers `hello` with its version and the agencies it checks, and the two requests of Settings' "Try the checks": `dry-run` (with `hostAccess`, whether Chrome lets it on that agency's site) and `padi-session` (`no_access` when Chrome keeps it off PADI's hosts).
- `shape.js`: `describePageShape`, the page-shape report: the path without its query string, title, top headings, each box's tag, type and label words, buttons' words, counts, password and captcha flags (a captcha frame that has drawn its box, never an empty widget or reCAPTCHA's invisible badge), every word cut to `PAGE_SHAPE_WORDS` and the diver's names always "_". Never a value, a cell or a line of the page.
- `sample.html` and `sample.js`: "Try the checks"' dry run. A form shaped by one agency's `fields`, filled by `fill.js` with a made-up diver; the form stops the submit and the page tells the service worker what was found, typed and pressed. CMAS's holds both its searches, each with its own button, and is tried by code and by names and birth date. No agency is opened. PADI has none.
- `icons/`: the 16, 48 and 128 px icons the manifest names (`icons`); the stores ask for the 128.
- `bridge.js`: on DiveDay's pages, sets the `data-diveday-cert-check` marker and carries messages.

`src/lib/cert-check-extension.test.ts`, `src/lib/cert-check-extension-fill.test.ts` and `src/lib/cert-check-extension-excerpt.test.ts` test this folder, and `e2e/agency-check-extension.spec.ts` installs it in a real Chromium against stand-in agency pages: `pnpm e2e:run e2e/agency-check-extension.spec.ts --reporter=line` after `pnpm e2e:build`, with the full Chromium (`pnpm exec playwright install chromium`; the headless shell cannot load an extension).

## Try it locally

1. Open `chrome://extensions` (or `edge://extensions`) and turn on Developer mode.
2. To try it against `pnpm dev`, add `"http://localhost/shop/*"` to the content script's `matches` in `manifest.json`, and leave it out of anything you publish. Chrome ignores the port in a match pattern, so a published localhost pattern would let any local web app use the extension.
3. Choose "Load unpacked" and pick this folder.
4. Open a diver's record with a pending level card from one of the seven agencies (a TDI card is searched on SDI's page). "Check with <agency>" is now a button. A PADI card needs the diver's birth date on file and the shop's "PADI checks (beta)" switch on.

Settings, Bookings, "Card checks", says whether this browser has it and which version, and its "Try the checks" runs the extension on its own sample pages, asks Chrome whether the extension may go on each agency's site (Extensions, DiveDay certification check, Details, Site access), reads whether a PADI Pros' Site tab is signed in, and gives a report to copy into an email to DiveDay. Run it first, before a real check.

## Test the PADI eLearning check

The PADI page is a best guess (#2259). To test it for real:

1. Load the extension as above and sign in to the PADI Pros' Site in the same browser.
2. Open a PADI course session with learning materials, and a student whose eLearning you know is finished. Open their row's details and press "Check eLearning with PADI".
3. If it answers "Couldn't read PADI's page" or "PADI's page has changed", the `agency_check.page_shape` log line for it holds the page's boxes and buttons; open `https://pro.padi.com/` yourself, find where a student's eLearning is searched, and correct `ELEARNING.padi` in `agencies.js` (the page address) and, if the search box is not found, `PATTERNS.email` in `fill.js`.
4. If it reads the page but gets the answer wrong, copy the page's text into a new case in `src/lib/elearning-check.test.ts` and fix `judgeElearningPage`.

## Test DiveChek against the real page

Moved to the [cert-check extension runbook](../docs/engineering/cert-check-extension-runbook.md): the session anyone with Chrome runs against the public lookups, the PADI session with the first pilot shop's Pro, how to read what they send back, and the exits from "beta".

## Publish

Bump `version` in `manifest.json` and `VERSION` in `protocol.js` together; a test holds them equal. When the fix must reach every browser before it checks again, raise `MIN_EXTENSION_VERSION` in `src/lib/cert-check-extension.ts` to it, and the stand-in versions the e2e specs announce.

`node scripts/pack-extension.mjs` writes the zip, leaving out this README and `store/`, and refuses a localhost match or a `manifest.json` version that `protocol.js` does not announce. The listing text is [store/listing.md](store/listing.md); the steps are the runbook's [Publishing](../docs/engineering/cert-check-extension-runbook.md#publishing). Once the listing exists, put its address in `EXTENSION_STORE_URL` (`src/lib/cert-check-extension.ts`), and Settings shows "Add to Chrome".

## When a check cannot run

A check that Chrome stops says so, never that the agency's page could not be read:

- **Chrome updated or removed the extension while DiveDay stayed open.** The old content script can no longer reach the extension, so it answers at once with `extension_reloaded`, takes its marker off the page, and the staffer reads "The extension was updated. Reload this page." A "Check all" stops there.
- **Chrome's site access keeps the extension off the agency's site** (a managed machine, or "On click"). The check opens nothing and answers `no_access`; the staffer reads where to turn it on: Extensions, DiveDay certification check, Details, Site access.

Every judged check writes one `agency_check.verdict` line to DiveDay's log (agency, verdict code, extension version, shop; never the page's words), and a card keeps its last verdict short of a match, with who ran it and when, so the next staffer sees it was checked and a "Check all" passes over it for a day.

