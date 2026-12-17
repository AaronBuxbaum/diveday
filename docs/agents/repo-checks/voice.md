# voice

The voice one (`scripts/check-voice.mjs`) refuses the mechanical half of the list in
[docs/design/brand.md](../../design/brand.md)'s "What gives us away": a **prose em-dash** (one between
two clauses of three or more words, or anywhere in a string carrying a sentence terminator), the
**intensifiers** (*actually, genuinely, simply, quietly, truly, seamless, effortless, robust,
empower, streamline, leverage*), the **lead-ins** (*here's how, the best part, rest assured, say
goodbye to, whether you're*), the **"not just" contrast**, and the **staccato run** of short
sentences that each begin "No". Every message bundle under `src/i18n/locales/`, per locale, and a
locale with no word list is a failure rather than a pass.

It exists because every word of DiveDay is written by a language model, and a language model has a
house style. On 2026-09-03 the marketing bundle carried an em-dash in one sentence out of five, the
"not a project, a file" contrast twenty-eight times, four "Here's how" lead-ins and a "No X. No Y.
No Z." pricing hero; the staff bundles carried 573 more prose dashes. Each sentence read well on its
own. Together they read as the voice a buyer has learned to skim, and a page that exists to be
believed cannot afford that. A regex cannot see an aphorism heading or a rhetorical question, so
those stay in the brand doc and the [brand-voice](../../../.claude/skills/brand-voice/SKILL.md)
checklist; what it *can* see it refuses outright.

It also holds the **house apostrophe**: `’` (U+2019) everywhere a person reads it, and a straight
`'` is a hit. This one is typography rather than a mannerism, and it lives here because both
spellings had been landing since the bundles existed — 613 strings carrying 726 straight apostrophes
against 216 strings spelling it `’`, colliding inside single objects (`shared.json`'s
`medicalClearance` group held `"Date of the physician's evaluation"` a few keys from `"Nothing of
this diver’s is waiting…"`). Nothing on screen distinguishes them. Playwright's `getByRole(name)`
and `getByText` do, and every e2e spec here deliberately hard-codes the English a user sees, so a
spec author had to guess which spelling a bundle used and found out from a shard ten minutes later:
PR #1365 (`24f18a2`) cost a full CI round on one character (issue #1367). The rule sits beside
`proseDashes` rather than in `RULES`, so a third locale inherits it without naming a word list.

Six values keep a straight apostrophe, all of them ICU MessageFormat quoting rather than prose: in
DOUBLE_OPTIONAL mode `'` opens a literal span only when the next character is `{`, `}` or `#`, which
is what shows a shop the literal `'{depth18}'` marker to type and what escapes WhatsApp's `'{{1}}'`
past ICU. A curly quote there would print *and* leave `{depth18}` to be read as a missing argument.
The guard strips exactly `'[{}#][^']*'` first — the same shape as `namesAnArgument` in
`scripts/check-raw-messages.mjs`, and deliberately not a blanket `'[^']*'`, which would swallow
everything between two prose apostrophes. The keys are `courses.edit.depthMarkersHint` and
`courses.edit.errorDepthPlaceholder` in both locales, and `notifications.whatsappTemplate.body` in
both. Note that the sweep also forced the `leadIn` and `notJust` patterns to spell contractions
`['’]`: a pattern naming only `'` would have kept passing its own fixtures and never fired on a real
string again.

The **house ellipsis** sits beside it on the same reasoning: `…` (U+2026), and three periods are a
hit. Five pending labels said "Saving..." against 281 strings spelling it `…` (UX review
2026-10-13, item 38). The same review measured the three shape rules over the app bundles and kept
them off: the 63 hits left after one sweep are a refusal's next action or an ICU plural's two
branches, and the reasoning is at `SHAPE_SCOPES` in the script.

The **exclamation mark** is a hit in `diver.json` and its `content/` sections alone, `¡` and `!` both: four diver strings
ended in one ("See you on the boat!") against a bundle that otherwise keeps a plain voice (fifth-loop
ideas, item 24). Two are exempt: `notifications.whatsappTemplate.body`, the template Meta
reviews for each shop at sign-up, and `fallback.recap.reviewText`, the review a sample diver types in the
homepage walkthrough (her words, not ours); the list is `EXCLAMATION_ALLOWLIST` in the script.

It holds the **house quotation marks** the same way: `“ ”` everywhere a person reads them, and a straight `"` is a hit. Same collision as the apostrophe at a fifth of the volume — 24 strings carrying 54 straight characters against 238 spelling them curly when this was swept (issue #1664), and colliding one scroll apart: `marketing.guides.fareharbor.coexist.intro` read *everything between "booked" and "back at the dock"* while `…eve.coexist.intro` made the same move in `“ ”`. On a page whose whole purpose is to be believed that reads as a typographic slip rather than a choice.

**It has no exemption list, which is the difference worth knowing.** The apostrophe rule must strip ICU-quoted spans because a straight `'` is what *makes* `'{depth18}'` a literal. `"` means nothing to ICU in any mode, so no value needs it, and the rule landed at zero the same day it was written. More than half the sweep was not marketing prose but the CSV importer's row notes in `settings.json`, which quote an interpolated value — `Email “{email}” doesn’t look valid` — and those are prose too: the value is read aloud inside a sentence rather than set as a code literal. Spanish sweeps identically; `src/i18n/locales/es-ES/README.md` settles `“ ”` over the peninsular `« »`, so like the apostrophe this sits beside `proseDashes` rather than in `RULES`.

**Four shapes joined it on 2026-09-24** (H-20260903-voice-public-pages-speak, the voice decision), on the public pages' strings
only — `marketing.*`, `switching.*`, `account.onboard.*` and every route's `metadata` — because
the 2026-09-03 sweep had removed the words a model overuses and left its shapes: measured
afterwards over the five marketing pages, a mirrored pair in the hero of three of them, a list of
three with a tail in most founder paragraphs, 36 sentences of five words or fewer most of them a
beat after a long one, and "from day one" seven times
([docs/design/voice-strategies-20260917.md](../../design/voice-strategies-20260917.md)). Each is named
as narrowly as a regex can name it, and the "leaves alone" cases in `scripts/check-voice.test.mjs`
carry at least as much weight as the refusals:

- The **mirrored pair**: two clauses of one sentence, each three or more words, joined by a
  conjunction, that open with the same two words or close on the same two words before the last
  ("nothing gets asked twice and nothing gets missed once"; "come in with a file and leave with a
  button"). A pair opening on an article or possessive ("a wait list … and a last-minute list") is
  a list of two things and is left alone, as is any factual pair with different words at both ends.
- The **anaphoric triplet**: a comma list whose second and third items open with the same word,
  carried by the first item too ("paper never crashes, never logs you out, and never needs five
  taps"). Articles, possessives, "one", the infinitive's "to" and the ledger's "no"/"ni"/"sin"
  are exempt, so "a whiteboard, a clipboard, a spreadsheet", "your colour, your typeface, your
  cover photo", "one roster, one waiver, one crew" and "no setup fee, no contract, no card" are
  lists of things and stay.
- The **tag sentence**: a value's last sentence of four words or fewer, carrying no digit,
  placeholder or arrow, after a sentence of seven or more ("One answer, all day." "It does not
  decide."). A short sentence mid-paragraph is speech and stays, which is what lets `/about`'s
  spoken register keep "That's the bar." A key under `.errors.` is a notice and is never measured
  for shape: its short last sentence is the next action.
- The **house phrase**: three consecutive words, at least two of them content words, on more than
  two distinct pages of one bundle. Pages are the second key segment (`marketing.home`,
  `switching.spreadsheet`); the shared namespaces rendered on several pages by design
  (`marketing.common`, `features`, `featureChrome`, `price`, `export`, `capabilities`,
  `guides.shared`, `switching.common`, `switching.concierge`) are never compared, the five
  competitor guides count as one page because they mirror each other's structure on purpose, the
  twelve feature pages count as twelve (`marketing.featurePages.waivers` is the waivers page: they
  share a template, whose words are `featureChrome`, and none of each other's), and a conjunction ends a
  phrase so "rental sizes and certification records" is two names rather than one. Number words
  are content ("from day one", "one ZIP"): the sixteen "one ZIP / button / number / price" were
  the phrase this rule was written for. `HOUSE_PHRASE_ALLOWLIST` holds the names of things
  ("the live demo", "your own Stripe account", "hoja de cálculo"), and a phrase joins it because
  it is what the thing is called, never because it reads well. The hit is reported once per
  phrase, naming the pages.

**Implementation words joined it on 2026-10-10** (issue #2104), on the same public-page strings as the shapes, in both locales: *sync* and *synchronize* in every form, *cache*/*cached*, *fail-closed*, *offline-first*, and the Spanish *sincroniz-* and *caché*/*en caché* (rule `implementation`). The marketing-page skill's checklist already forbade them; the boat manifest feature page shipped a description saying roll calls "sync" when the phone reconnects anyway, and a reviewer caught it by reading. *Encrypted* (Spanish *cifrado*, *encriptado*) is refused the same way (rule `encryption`) except on the keys in `ENCRYPTION_ALLOWLIST`, each with its reason beside it: the privacy page's paragraphs on what a crew phone holds offline, on what the push service is handed, and the Spanish "contraseña cifrada". There it is the fact a reader came for. The allowlist is keyed rather than per page, so a new privacy paragraph has to argue for its word. *API*, *database* and *webhooks* are deliberately not refused: the switching guides use them correctly about the incumbents' products, and a buyer comparing exports asks by those words.

**American spelling joined it on 2026-10-06** (H-20261006-english-we-spell): *colour*, *centre*, *cancelled*, *grey*,
*enrolment* and the rest of `BRITISH_SPELLINGS` are refused in every English bundle value, in a
route's metadata, and in every prose literal (a string with a space in it) in a non-test `.ts`/`.tsx`
under `src/` — the course and dive-site templates, the demo seeds and the export descriptions are
copy that never passes through a bundle. A one-word literal is a name (the `cancelled` booking
status) and is not read; comments and tagged templates (``sql`…` ``) are skipped by a small tokenizer
(`stringLiterals`). The list names every form whole rather than matching `-ise` or `-our`, which
would refuse *advise*, *promise*, *four* and *your*.

A short label separator is deliberately not a hit: "Boarded — tap again to undo" and "Checked in —
2" are not sentences, and the tell is the dash that replaced a full stop or a comma in running
prose. Ratcheted per file (`scripts/ratchets.json`'s `voice` section) exactly like `check:copy` (`--write`
banks a fall and refuses a rise, `--absorb` records growth arriving from a merge, `--report
[prefix]` lists every hit with its key and rule). It landed at zero, so it behaves as a full gate
today; the ratchet is there for the branch cut before the sweep.
