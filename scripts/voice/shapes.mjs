/**
 * The four shape rules (H-20260903-voice-public-pages-speak):
 *
 * - **Mirrored pair.** Two clauses of three or more words joined by a conjunction that open
 *   or close on the same two words ("come in with a file and leave with a button"). A factual
 *   pair with different ends ("no setup fee and no annual contract") is left alone.
 * - **Anaphoric triplet.** A comma list whose items all open with the same word ("never
 *   crashes, never logs you out, and never needs five taps"). Articles and "no" are exempt:
 *   a list has however many items are true.
 * - **Tag sentence.** A last sentence of four words or fewer, with no number, placeholder or
 *   arrow, after a sentence of seven or more; a short sentence elsewhere is speech.
 * - **House phrase.** Three consecutive words, two of them content words, on more than two
 *   distinct pages of a bundle. Names of things are exempt by list.
 *
 * The per-value shapes apply to the public pages' strings only (`SHAPE_SCOPES`): a product
 * screen's notice is the divemaster's register, where the short last sentence is the next
 * action, and the mirrored-pair rule reads an ICU plural's two branches as a mirror. The
 * house-phrase rule is per file and compares those same namespaces.
 */
export const SHAPE_SCOPES = ["marketing.", "switching.", "account.onboard.", "metadata."];

/** Values whose shape is the founder's own wording, by bundle key, each with its reason; read for typography and words only. */
const SHAPE_ALLOWLIST = new Map([
  [
    "marketing.home.chat.note",
    "'who signed, who paid, and who can’t board yet' names the three questions the chat above it asks (Aaron's wording, 2026-11-19)",
  ],
]);

export function inShapeScope(key) {
  if (SHAPE_ALLOWLIST.has(key)) return false;
  if (/\.errors?\./.test(key)) return false;
  return SHAPE_SCOPES.some((prefix) => key.startsWith(prefix));
}

const CONJUNCTION_WORDS = new Set(["and", "but", "or", "nor", "y", "e", "o", "u", "pero", "ni"]);
const CONJUNCTIONS = /\s+(?:and|but|or|nor|y|e|o|u|pero|ni)\s+/i;
const SENTENCE_END = /(?<=[.!?…])\s+/;

/** Lower-case words with punctuation stripped, placeholders and tags removed. */
function wordsOf(text) {
  return text
    .toLowerCase()
    .replace(/\{[^}]*\}/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/[^\p{L}\p{N}\s'’-]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Words a list or pair may open every item with: articles, possessives, "one", "to", and "no"/"ni"/"sin". */
const DETERMINERS = new Set(
  "a an the your our their its my one to no un una unos unas el la los las tu tus su sus mi mis nuestro nuestra nuestros nuestras ni sin".split(
    " ",
  ),
);

function sentencesOf(value) {
  return value
    .split(SENTENCE_END)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

export function mirroredPairs(value) {
  const found = [];
  for (const sentence of sentencesOf(value)) {
    const clauses = sentence.split(CONJUNCTIONS).map(wordsOf);
    for (let index = 1; index < clauses.length; index += 1) {
      const a = clauses[index - 1];
      const b = clauses[index];
      if (a.length < 3 || b.length < 3) continue;
      const sameOpening = !DETERMINERS.has(a[0]) && a[0] === b[0] && a[1] === b[1];
      const sameClosing =
        a[a.length - 2] === b[b.length - 2] && a[a.length - 3] === b[b.length - 3];
      if (sameOpening || sameClosing) {
        found.push({
          rule: "mirrored-pair",
          text: `${a.slice(0, 4).join(" ")}… / ${b.slice(0, 4).join(" ")}…`,
        });
      }
    }
  }
  return found;
}

function anaphoricTriplets(value) {
  const found = [];
  for (const sentence of sentencesOf(value)) {
    const items = sentence
      .split(/,\s*/)
      .map((item) => item.replace(/^(?:and|or|y|e|o|u)\s+/i, ""))
      .map(wordsOf)
      .filter((item) => item.length > 0);
    for (let index = 2; index < items.length; index += 1) {
      const word = items[index][0];
      if (DETERMINERS.has(word) || word !== items[index - 1][0]) continue;
      if (!items[index - 2].includes(word)) continue;
      found.push({ rule: "anaphoric-triplet", text: `${word} …, ${word} …, ${word} …` });
      break;
    }
  }
  return found;
}

const TAG_MAX_WORDS = 4;
const TAG_AFTER_WORDS = 7;

function tagSentences(value) {
  const sentences = sentencesOf(value);
  if (sentences.length < 2) return [];
  const last = sentences[sentences.length - 1];
  const previous = sentences[sentences.length - 2];
  if (/[\d{}→<>@]/.test(last) || !/[.!?…]$/.test(last)) return [];
  const lastWords = wordsOf(last);
  if (lastWords.length === 0 || lastWords.length > TAG_MAX_WORDS) return [];
  if (wordsOf(previous).length < TAG_AFTER_WORDS) return [];
  return [{ rule: "tag-sentence", text: last }];
}

/** Every per-value shape, for a key in scope. */
export function shapeTells(value) {
  return [...mirroredPairs(value), ...anaphoricTriplets(value), ...tagSentences(value)];
}

/**
 * Which public page a bundle key belongs to, or `null` for a namespace rendered on several
 * pages by design or a product-screen key. The competitor guides are one page: they mirror
 * each other on purpose.
 */
const SHARED_NAMESPACES = [
  "marketing.common.",
  "marketing.featureChrome.",
  "marketing.price.",
  "marketing.export.",
  "marketing.capabilities.",
  "marketing.guides.shared.",
  "switching.common.",
  "switching.concierge.",
];

export function pageOf(key) {
  if (SHARED_NAMESPACES.some((prefix) => key.startsWith(prefix))) return null;
  if (key.startsWith("marketing.guides.")) return "guides";
  // Each feature page is its own page, unlike the guides.
  if (key.startsWith("marketing.featurePages.")) return `featurePage.${key.split(".")[2]}`;
  const [head, page] = key.split(".");
  if (head === "marketing" || head === "switching") return `${head}.${page}`;
  if (key.startsWith("account.onboard.")) return "onboard";
  return null;
}

/** Function words, per locale. Number words are deliberately absent: "one ZIP" is a house phrase. */
const STOPWORDS = {
  "en-US": new Set(
    "a an the and or but of to in on at for with from by is are was were be been it its your you we our us they their them this that these those as not no if so do does did than then into out up off all any every each can will what who when where which there here have has had my me he she him her his own same about over before after until while whether only more most other some such like once just also very".split(
      " ",
    ),
  ),
  "es-ES": new Set(
    "un una unos unas el la los las y e o u de del en con por para es son se su sus tu tus que lo al a no ni sin como más cada todo toda todos todas hay ya si este esta esto ese esa eso le les me te nos mi mis nuestro nuestra nuestros nuestras uno otra otro otras otros aquí allí entre sobre desde hasta cuando donde quién qué cuál cuáles pero también muy solo sólo está están ser era fue han ha he hemos cualquier cualquiera propio propia propios propias mismo misma mismos mismas primer primera primero tras ante según además aunque porque así tan tanto algo nada nadie ningún ninguna ninguno mucho mucha muchos muchas poco poca pocos pocas".split(
      " ",
    ),
  ),
};

/** Names of things, which several pages may call by the same three words. */
export const HOUSE_PHRASE_ALLOWLIST = new Set([
  "the live demo",
  "try the live demo",
  "the sample shop",
  "a real person",
  "real person reads",
  "person reads it",
  "your own stripe",
  "own stripe account",
  "the pricing page",
  "a dive shop",
  "the dive day",
  "roll call",
  "the roll call",
  "run roll call",
  "certification records",
  "the export button",
  "the head count",
  "a head count",
  "with no signal",
  "the night before",
  "the first day",
  "first day of",
  "the boat leaves",
  "before the boat",
  "the demo is",
  "demo is the",
  "is the sample",
  "switching to diveday",
  "one row per",
  "no setup fee",
  "date of birth",
  "the full list",
  "book now button",
  "needs you list",
  "hoja de cálculo",
  "control de certificaciones",
  "registros de certificación",
  "día de buceo",
  "contacto de emergencia",
  "tallas de alquiler",
  "historial de pagos",
  "fecha de nacimiento",
  "centros de buceo",
  "centro de buceo",
  "base de datos",
  "cuota de alta",
  "de venta minorista",
  "como propietario capitán",
  "un precio único",
  "precio único de",
  "antes de guardar",
  "ajustes cualquier día",
  "el centro de",
  "de buceo",
  "la demo",
  "la demo en",
  "demo en vivo",
  "una persona real",
  "persona real lo",
  "real lo lee",
  "tu propia cuenta",
  "propia cuenta de",
  "cuenta de stripe",
  "la página de",
  "página de precios",
  "pase de lista",
  "el pase de",
  "primer día de",
  "día de la",
  "de la prueba",
  "sin señal",
  "la noche anterior",
  "nombre del centro",
  "centro de muestra",
  "la vista previa",
  "lista de espera",
  "sitio de buceo",
  "equipo de alquiler",
  "manifiesto de barco",
  "manifiesto del barco",
  "la lista pendiente",
  "la pestaña equipo",
  "inicio de sesión",
  "exportación de datos",
  "lee una persona",
  "la lista completa",
  "comisión por reserva",
  // A defined term (ADR 20261108-configured-pricing) that must not drift between pages.
  "the card money",
  "card money taken",
  "money taken through",
  "taken through diveday",
  "del dinero cobrado",
  "dinero cobrado con",
  "cobrado con tarjeta",
  "tarjeta a través",
  "través de diveday",
  "teléfono sin señal",
]);

/** Phrases repeated across pages of one bundle: one hit per phrase, naming its pages. */
export function housePhrases(entries, locale) {
  const stopwords = STOPWORDS[locale];
  if (!stopwords) throw new Error(`no stopword list for locale ${locale}`);
  const pagesByPhrase = new Map();
  for (const { key, value } of entries) {
    const page = pageOf(key);
    if (!page) continue;
    // A conjunction ends a phrase.
    const words = wordsOf(value).map((word) => (CONJUNCTION_WORDS.has(word) ? null : word));
    for (let index = 0; index + 3 <= words.length; index += 1) {
      const gram = words.slice(index, index + 3);
      if (gram.some((word) => word === null || /\d/.test(word))) continue;
      if (gram.filter((word) => !stopwords.has(word)).length < 2) continue;
      const phrase = gram.join(" ");
      if (HOUSE_PHRASE_ALLOWLIST.has(phrase)) continue;
      if (!pagesByPhrase.has(phrase)) pagesByPhrase.set(phrase, new Set());
      pagesByPhrase.get(phrase).add(page);
    }
  }
  const found = [];
  for (const [phrase, pages] of pagesByPhrase) {
    if (pages.size <= 2) continue;
    found.push({ key: `“${phrase}”`, rule: "house-phrase", text: [...pages].sort().join(", ") });
  }
  return found;
}

/**
 * Implementation words (how the software does a thing, where a buyer wants what happens), on
 * the public pages' `SHAPE_SCOPES` only. "API", "database" and "webhooks" are deliberately
 * absent: the switching guides use them correctly. Spanish boundaries are spelled out because
 * `\b` does not treat an accented letter as part of a word.
 */
const ES_EDGE_BEFORE = "(?<![A-Za-zÀ-ÿ])";
const ES_EDGE_AFTER = "(?![A-Za-zÀ-ÿ])";
const IMPLEMENTATION_WORDS = {
  "en-US": {
    implementation:
      /\b(?:sync(?:s|ed|ing)?|synchroni[sz](?:e|es|ed|ing|ation)|cach(?:e|es|ed|ing)|fail[- ]closed|offline-first)\b/gi,
    encryption: /\b(?:en|de)crypt(?:s|ed|ing|ion)?\b/gi,
  },
  "es-ES": {
    implementation: new RegExp(
      `${ES_EDGE_BEFORE}(?:sincroniz[a-zà-ÿ]*|(?:en )?cach[eé]s?|fail[- ]closed|offline-first)${ES_EDGE_AFTER}`,
      "gi",
    ),
    encryption: new RegExp(
      `${ES_EDGE_BEFORE}(?:cifrad[oa]s?|cifrar|encriptad[oa]s?|encriptar)${ES_EDGE_AFTER}`,
      "gi",
    ),
  },
};

/** Where "encrypted" is the fact a reader came for, by bundle key, with the reason beside each. */
export const ENCRYPTION_ALLOWLIST = new Map([
  [
    "marketing.privacy.collect.devicesBody",
    "what a crew phone holds offline and why it cannot be read off the device",
  ],
  [
    "marketing.privacy.processors.pushBody",
    "what the push service is handed: a payload it cannot read",
  ],
  [
    "marketing.privacy.collect.staffBody",
    "the stored password, which Spanish calls 'contraseña cifrada'",
  ],
]);

export function implementationWords(value, locale, key = "") {
  const rules = IMPLEMENTATION_WORDS[locale];
  if (!rules || !inShapeScope(key)) return [];
  const found = [];
  for (const [rule, pattern] of Object.entries(rules)) {
    if (rule === "encryption" && ENCRYPTION_ALLOWLIST.has(key)) continue;
    pattern.lastIndex = 0;
    for (const match of value.matchAll(pattern)) found.push({ rule, text: match[0] });
  }
  return found;
}
