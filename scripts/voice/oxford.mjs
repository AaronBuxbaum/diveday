/**
 * The Oxford comma: an English list of three or more takes a comma before its "and" or "or".
 * Spanish takes none (RAE), so this rule is en-US only.
 *
 * Conservative: it would rather miss a list than call a clause a list. It splits the sentence
 * up to a bare ` and ` or ` or ` on commas and names the conjunction when there are three or
 * more parts (each of the last two one to four words), or two parts where the first is one
 * or two words or follows a list-introducing word. It leaves alone a pair, two participles,
 * an item already behind a conjunction, a sentence opening on a subordinator, and anything
 * inside an ICU argument. Other non-lists take `OXFORD_ALLOWLIST`, keyed by matched text.
 */
const WORD = String.raw`[\p{L}\p{N}’-]+`;
const OXFORD_PATTERN = new RegExp(
  `(?<=[\\p{L}\\p{N}’)]), (${WORD}(?: ${WORD}){0,3}) (and|or) `,
  "gu",
);
const OXFORD_CLAUSE_OPENERS =
  /^(?:if|when|once|after|before|because|while|although|unless|since|as|until|whether|though|so|in|on|at|during|for|yes|no)\b/i;
const OXFORD_NEGATED_ITEM = /^(?:do not|don’t|never|not|nor|without|no [\p{L}]+ing)(?![\p{L}-])/iu;
const OXFORD_CLAUSE_ITEM =
  /^(?:so|but|then|where|which|who|while|because|before|after|now|with)\b/i;
const OXFORD_DIRECTIONS = new Set(["north", "south", "east", "west", "up", "down", "back", "out"]);
const OXFORD_LIST_INTRODUCERS = new Set("by including like of plus between across".split(" "));

/** Values whose "and" or "or" is not closing a list, by bundle key, each with its reason; a key exempts the whole value. */
const OXFORD_ALLOWLIST = new Map([
  [
    "marketing.featurePages.onlineBooking.step2Body",
    "'pay in full or leave a deposit' joins two verbs",
  ],
  [
    "marketing.featurePages.certifications.step1Body",
    "'on the departure or on its sites' is a pair of places",
  ],
  ["marineLife.species.black-tunicate.tip", "'it clenches and squirts' joins two verbs"],
  ["marineLife.species.boga.description", "'above and silver below' is a clause, not an item"],
  ["marineLife.species.golden-coral-shrimp.tip", "'with a light and never a hand' is a pair"],
  [
    "marineLife.species.lavender-rope-sponge.description",
    "'upright or trailing' is a pair of adjectives",
  ],
  [
    "marineLife.species.leatherback-sea-turtle.description",
    "'ridged lengthwise and flecked white' joins two descriptions",
  ],
  ["marineLife.species.massive-starlet-coral.tip", "'keep hands and fins off' is a pair"],
  ["marineLife.species.silky-shark.description", "'above and pale below' is a clause, not an item"],
  ["main.notice.deskPaymentInvalid", "'card and cash' is one option in the list"],
  ["main.profile.heroHint", "'1600 px wide or more' is one phrase"],
  ["import.issues.dobInvalid", "'1900 or later' is one phrase"],
  ["form.endpointHint", "'no bucket or path' is one phrase"],
  ["thread.next.gear", "'renting or bringing your own' is one choice"],
  ["notifications.bookkeeperConfirmation.body", "'divers’ and crew names' is one phrase"],
  ["questions.alreadyAsked", "'the certification card and agency' is one item"],
]);

function wordCount(text) {
  return text.trim() === "" ? 0 : text.trim().split(/\s+/).length;
}

/** Phrases where "and" or "or" belongs to a name or a fixed pair; a conjunction inside one is skipped. */
const OXFORD_PHRASES = [
  "Turks and Caicos",
  "St Vincent and the Grenadines",
  "soft and hard corals",
  "green and hawksbill turtles",
  "hard and soft coral",
  "an anchor or two",
  "north and south of the beach",
  "with or without a guide",
  "sunk upright in 1997 and painted",
  "stay outside and watch",
  "baitfish gather and the big",
  "work along it and over the edge",
  "a long ride west and south",
  "a swim out and back",
  "wet or dry?",
  "now and then",
  "square and triangle search patterns",
  "strange animals and a colorful wall",
  "A warm, patient crew and a brilliant final drift",
  "practice clearing your mask and recovering your regulator",
  "weighting and buoyancy",
  "strobe and video light positioning",
  "first aid and wound care",
  "running over and around it",
  "dated and marked",
  "is trusted and marked",
  "copied in and made",
  "mottled brown and gray",
  "perched on corals and sponges",
  "draped over sponges and sea fans",
  "dived along the wall and back",
  "seized by US Customs and sunk",
  "covered in soft corals and sea fans",
  "dressed in barrel and basket sponges",
];

function before0(value, index) {
  return value.slice(Math.max(0, value.lastIndexOf(". ", index) + 1), index);
}

export function oxfordCommas(value, key = "") {
  const found = [];
  if (OXFORD_ALLOWLIST.has(key)) return found;
  const phrases = OXFORD_PHRASES.flatMap((phrase) =>
    [...value.matchAll(new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"))].map((m) => [
      m.index,
      m.index + phrase.length,
    ]),
  );
  for (const match of value.matchAll(OXFORD_PATTERN)) {
    const [, item, conjunction] = match;
    const text = `, ${item} ${conjunction}`;
    const itemWords = item.split(" ");
    const conjunctionAt = match.index + match[0].length - conjunction.length - 1;
    if (phrases.some(([start, end]) => conjunctionAt >= start && conjunctionAt < end)) continue;
    if (/^not\b/.test(value.slice(match.index + match[0].length))) continue;
    // A negated pair, an "either … or" and a direction are not lists.
    if (OXFORD_NEGATED_ITEM.test(item) || OXFORD_CLAUSE_ITEM.test(item)) continue;
    if (/\beither\b/i.test(`${before0(value, match.index)} ${item}`)) continue;
    if (OXFORD_DIRECTIONS.has(item.toLowerCase())) continue;
    if (/^(?:and|or)$/i.test(itemWords[0])) continue;
    const participle = /ed$/i.test(itemWords[0]) || /ed$/i.test(itemWords[itemWords.length - 1]);
    // Inside an ICU argument the comma is syntax.
    const before = value.slice(0, match.index);
    const open = before.lastIndexOf("{");
    if (open !== -1 && open > before.lastIndexOf("}")) continue;
    const cut = Math.max(...[". ", "? ", ": ", "; ", "("].map((mark) => before.lastIndexOf(mark)));
    const sentence = before.slice(cut + 1).trim();
    if (OXFORD_CLAUSE_OPENERS.test(sentence) && !sentence.includes(",")) continue;
    const parts = [...sentence.split(", "), item];
    const previous = parts[parts.length - 2];
    let list = false;
    if (parts.length >= 3) {
      // Three or more parts are a list even when the last two are participles.
      list = wordCount(previous) <= 5;
    } else if (participle) {
      continue;
    } else {
      const lead = previous.trim().split(/\s+/);
      list =
        lead.length <= 2 ||
        (lead.length <= 4 &&
          lead.slice(0, -1).some((word) => OXFORD_LIST_INTRODUCERS.has(word.toLowerCase())));
    }
    if (!list) continue;
    found.push({
      rule: "oxford-comma",
      text,
      index: match.index + match[0].length - conjunction.length - 2,
    });
  }
  return found;
}

/** Source files whose literals no reader sees as copy: model instructions, the erasure data dictionary, test support. */
export const OXFORD_EXEMPT_FILES = new RegExp(
  [
    "^src/(?:",
    // A concept folder's rules, and the one-file prompt concepts (the instructions themselves).
    "features/[^/]+/[^/]+/rules\\.ts",
    "|features/[^/]+/(?:bench-note|booking-request|cert-scan|description-draft|monday-summary|recap-line|rental-note|review-flags|review-themes|same-person|site-brief|waiver-draft|website-reading)\\.ts$",
    "|lib/ai/assists/|db/schema/facts/)|\\.test-support\\.ts$",
  ].join(""),
);

/** The value with every Oxford comma the rule names put back. */
export function addOxfordCommas(value, key = "") {
  let out = value;
  for (const hit of oxfordCommas(value, key).sort((a, b) => b.index - a.index)) {
    out = `${out.slice(0, hit.index)},${out.slice(hit.index)}`;
  }
  return out;
}
