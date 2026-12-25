/**
 * **The settled words**: one row per concept whose screen word is decided, the word each locale
 * says, the words refused in its place, and what holds the refusal.
 * `node scripts/check-glossary.mjs --index` prints these rows as a table, and `scripts/check-vocabulary.mjs` reads them and refuses a refused word
 * in a message bundle. Two one-off word guards (the es-ES terminology check and the seat word)
 * became rows here.
 *
 * A concept has at most two names: its storage name and its screen name. The row is where a
 * reader learns both; a third name in a bundle is a guard failure.
 *
 * Plain `.mjs` for the reason `config/env-registry.mjs` gives: bare-`node` scripts read it.
 *
 * ## A row
 *
 * - `id`: the concept, kebab-case; the guard reports a failure under it.
 * - `term`: the glossary entry that defines it (`- **Term** —` in `docs/product/glossary/`), when
 *   it has one; `check:glossary` refuses a term that does not exist.
 * - `en`, `es`: the screen word in each locale.
 * - `refuse`: the shapes of the mistake, each `{ locale, word, pattern, says }` plus optional
 *   `scope` (a function of the bundle's path under its locale directory, e.g. `staff/trips.json`)
 *   and `keys` (a regex on the key path, for a word only wrong in one subject). `says` is printed
 *   under a failure, so it names the right word, not only the wrong one. The comment beside each
 *   pattern keeps the matching boundary: the near-miss it lets through, and why.
 * - `allow`: `<file>:<key.path>` -> why this one string is genuinely the other meaning; a key
 *   ending in `.` allows the whole subtree. Write the reason as if defending it.
 * - `heldBy`: for a row this guard does not read, what holds it instead.
 *
 * The Spanish decisions and their reasoning are `src/i18n/locales/es-ES/README.md`; this file owns
 * only what a machine can enforce. A term belongs here only when its meaning is settled and its
 * pattern avoids ordinary language: `coger` stays review-only because of innocent readings.
 */

/** True for a staff-facing bundle: `staff/<namespace>.json` under its locale. */
const isStaffBundle = (file) => file.startsWith("staff/");

/** Every bundle a person reads: the staff and diver bundles and content sections, not `words.json`. */
const isScreenBundle = (file) => file !== "words.json";

export const VOCABULARY = [
  {
    id: "seat",
    term: "Seat",
    en: "seat",
    es: "la plaza",
    // H-20261014-seat-is-the-word. The trip header read "4 spots left" beside "$95.00 per seat"
    // (third review, item 6, 2026-10-13), and the diver's pages "Grab a spot" then "You've got a
    // seat" (fourth review, item 7, 2026-10-14). Spanish says `plaza` on both sides and has no
    // second word to drift into.
    refuse: [
      {
        locale: "en-US",
        word: "spot",
        pattern: /\bspots?\b/i,
        scope: isScreenBundle,
        says: 'the number a shop sells is a "seat", for staff and divers alike (H-20261014-seat-is-the-word). Say seat, or allow the string in config/vocabulary.mjs with why it means a place, a mark or the verb',
      },
    ],
    allow: {
      "staff/incidents.json:form.locationHint":
        'a place, not capacity: "a spot on the reef" is where an incident happened',
      "content/marketing.json:featurePages.checkIn.summary":
        'the idiom "walk-ins added on the spot", meaning there and then',
      // The marine-life catalog grows by the species and says "spot" for markings in dozens of
      // them; listing each would only rot.
      "diver.json:marineLife.species.":
        "the field guide: a spot is a mark on a fish, a place on the reef or the verb, never capacity",
    },
  },
  {
    id: "shop",
    en: "shop",
    es: "el centro",
    refuse: [
      {
        locale: "es-ES",
        word: "tienda",
        // Word-bounded on both sides: `trastienda` (a shop's back office, all over the switching
        // guides) and `entiendas` ("no firmes nada que no entiendas", in the waiver's own notice)
        // both contain the letters and neither is the word. The README warns in as many words
        // not to let a find-and-replace eat the first of them.
        pattern: /\btiendas?\b/i,
        says: 'the dive shop is "el centro". "Tienda" means retail now, and "venta minorista" is the phrase when retail is what is meant',
      },
    ],
  },
  {
    id: "waiver",
    en: "waiver",
    es: "la exención",
    refuse: [
      {
        locale: "es-ES",
        word: "descargo, liberación",
        pattern: /\b(descargos?|liberaci[oó]n(es)?)\b/i,
        says: 'the waiver is "la exención", and the noun is feminine — every article and adjective reaching back to it moves with it (la, una, esta, firmada, archivada)',
      },
      {
        locale: "es-ES",
        word: "waiver",
        // Word-bounded so proper names like `Smartwaiver` and filenames like `waiver_records.csv`
        // remain valid.
        pattern: /\bwaivers?\b/i,
        says: 'the waiver is "la exención" in Spanish too: "Completa tu exención", "Exención firmada". The English word survives only inside a proper name or a file name',
      },
    ],
  },
  {
    id: "dive-site",
    term: "Dive site",
    en: "dive site",
    es: "el sitio de buceo",
    refuse: [
      {
        locale: "es-ES",
        word: "punto de buceo, punto de inmersión",
        // Keep POS `punto de venta` and forecast `punto de pronóstico` valid.
        pattern: /puntos? de (buceo|inmersi[oó]n)/i,
        says: 'a place you dive is "un sitio de buceo" — never "punto de buceo" or "punto de inmersión". One dive is "una inmersión"; "el punto" survives only for a literal coordinate',
      },
    ],
  },
  {
    id: "quotes",
    en: "“ ”",
    es: "“ ”",
    refuse: [
      {
        locale: "es-ES",
        word: "« »",
        // Guillemets read as peninsular typesetting; curly double quotes match both the English
        // source and Latin American usage.
        pattern: /[«»]/,
        says: "quotation marks are the curly double quotes “ ”, not guillemets « »",
      },
    ],
  },
  {
    id: "vosotros",
    en: "you",
    es: "tú",
    refuse: [
      {
        locale: "es-ES",
        word: "vosotros forms",
        // The accent placement is what makes this safe to match: `país` and `raíz` carry it on the
        // i and do not match, while every vosotros present-tense ending carries it on the a or e.
        pattern: /\w+(áis|éis)\b/i,
        says: "address one reader, not a group: tú forms only (revisa, toca, inténtalo), never vosotros",
      },
    ],
  },
  {
    id: "departure",
    en: "departure",
    es: "la salida",
    refuse: [
      {
        locale: "es-ES",
        word: "viaje (staff)",
        // Scoped to `staff/`: there `viaje` means a scheduled departure. Diver copy uses it for an
        // outing and remains outside this terminology rule.
        pattern: /\bviajes?\b/i,
        scope: isStaffBundle,
        says: 'a departure is "la salida" in the staff bundles, which say it 302 times against 7',
      },
    ],
  },
  {
    id: "press",
    en: "press",
    es: "presionar",
    refuse: [
      {
        locale: "es-ES",
        word: "pulsar",
        // Anchored word-initial and enumerated by inflection on purpose: `Impulso`
        // (staff/promos.json) and `expulse` (diver.json's octopus tip) both carry the letters
        // mid-word, and `pulso` and `pulsera` are correct nouns a medical or incident string may
        // yet need.
        pattern: /\bpuls(a|as|ar|ad[oa]s?|ando)\b/i,
        says: 'you press a control: "presiona", "mantén presionado". "Pulsar" reads as Spain',
      },
    ],
  },
  {
    id: "intro-session",
    en: "intro session",
    es: "el bautismo",
    refuse: [
      {
        locale: "es-ES",
        word: "sesión de iniciación",
        // `iniciación` means the entry-level course, which uses a different instructor ratio.
        // Narrow on purpose, because `iniciación` keeps the entry-level sense:
        // `trips.depthWarningNoCard` says "el límite de iniciación" and is right, and a real Open
        // Water session is "una sesión del curso de iniciación", which this does not take either.
        pattern: /\b(sesi[oó]n|ratio|clase)e?s? de iniciaci[oó]n/i,
        says: 'a taster dive (DSD/Try Scuba) is "un bautismo (de buceo)", masculine — "iniciación" is the entry-level course, which is the other ratio',
      },
    ],
  },
  {
    id: "wetsuit",
    en: "wetsuit",
    es: "el neopreno",
    refuse: [
      {
        locale: "es-ES",
        word: "talla de traje, traje",
        // Match only a size phrase without `seco` or a bare `traje`; drysuit and swimsuit phrases
        // remain valid.
        pattern: /\btallas? de trajes?\b(?!\s+secos?)|^trajes?$/i,
        says: 'the wetsuit is "el neopreno" — "Neopreno" on a kit list, "Talla de neopreno" on a fit form. "Traje" alone reads as the generic suit and sits one line from "Traje seco"',
      },
    ],
  },
  {
    id: "check",
    en: "check",
    es: "verificar, revisar",
    refuse: [
      {
        locale: "es-ES",
        word: "comprobar",
        // README's verificar/revisar paragraph. Exclude the valid noun `comprobante`; include the
        // `comprobar` / `comprobación` family and stressed forms (`comprueba`, `compruébalo`).
        pattern: /\bcompr(?:ob(?!antes?\b)|u[eé]b)\w*/i,
        says: 'confirming a fact against evidence is "verificar"; looking something over is "revisar". "Comprobar/comprobación" reads as Spain',
      },
    ],
  },
  {
    id: "manifest",
    term: "Manifest",
    en: "manifest",
    es: "el manifiesto",
    refuse: [
      {
        locale: "es-ES",
        word: "listado del barco",
        // The README distinguishes the boat manifest (`manifiesto`) from a roster (`listado`).
        // Refuse only the manifest phrase; bare `listado` and its ordinary participle remain valid.
        pattern: /\blistados? del? barcos?\b/i,
        says: 'the boat manifest is "el manifiesto" (masculine), as on every staff screen. "El listado" is a departure’s roster, which is a different list',
      },
    ],
  },
  {
    id: "buddy-team",
    term: "Buddy team",
    en: "buddy team",
    es: "la pareja de buceo",
    refuse: [
      {
        locale: "es-ES",
        word: "equipo de buceo (staff)",
        // Scoped to `staff/` for the gear-shaped phrase, because in diver.json "alquiler de equipo
        // de buceo" is the rental page and is right. Nothing in the staff bundles calls gear that;
        // it says "equipo de alquiler".
        pattern: /\bequipos? de buceo\b/i,
        scope: isStaffBundle,
        says: 'a buddy team is "una pareja de buceo" (feminine) — "equipo de buceo" reads as dive gear. The staff team stays "el equipo", gear stays "equipo de alquiler"',
      },
      {
        locale: "es-ES",
        word: "equipo de compañeros",
        // The marketing phrase, in any bundle: it can only mean a buddy team.
        pattern: /\bequipos? de compa[nñ]eros?\b/i,
        says: 'a buddy team is "una pareja de buceo" (feminine), on the public pages as on the Boat tab',
      },
      {
        locale: "es-ES",
        word: "equipo (buddy keys)",
        // The bare word in a string whose key is about buddy teams — "Equipo 01", "Deshacer
        // equipo", "Equipo: {names}". `keys` reads the key path, which is the one place the bundle
        // says what the string is about; the staff team and gear keys never say "buddy".
        pattern: /\bequipos?\b/i,
        keys: /buddy/i,
        says: 'in a buddy-team string the word is "pareja" ("Pareja 01", "Deshacer pareja") — "equipo" is the staff team or the gear',
      },
    ],
  },
  {
    id: "check-in",
    term: "Check-in",
    en: "check-in",
    es: "el check-in",
    refuse: [
      {
        locale: "es-ES",
        word: "registro de llegada",
        // The control verbs `Registrar` and `Registrado`, and a standalone record (`registro`),
        // stay.
        pattern: /\bregistros? de llegadas?\b|\bllegada y registro\b/i,
        says: 'check-in is "el check-in" (the feature, the phase, "Llegada y check-in"); the tap on a row stays "Registrar"',
      },
    ],
  },
  {
    id: "sign-up",
    en: "sign up",
    es: "anotarse",
    refuse: [
      {
        locale: "es-ES",
        word: "apuntarse",
        // The 2026-10-14 review found "Apuntándote…" on the wait-list button one line under
        // "Anótate en la lista de espera". Only the reflexive shapes, because the plain verb is
        // innocent and in the bundles: a backup endpoint "apunta a una dirección privada", the
        // field guide says "apunta tu luz" and "no le apuntes la luz a los ojos".
        pattern:
          /\bap[uú]nt(?:a(?:r|ndo)?|á(?:ndo)?)?(?:me|te|se|nos)\b|\b(?:me|te|se|nos)\s+ap[uú]nt\w*/i,
        says: 'joining a list is "anotarse" ("Anótate", "Anotándote…", "Anotarme en la lista de espera"). "Apuntarse" reads as Spain',
      },
    ],
  },
  {
    id: "computer",
    en: "dive computer",
    es: "la computadora de buceo",
    refuse: [
      {
        locale: "es-ES",
        word: "ordenador",
        // Enumerate the noun rather than matching a stem: `ordenada` and `ordenado` (sorted) are
        // valid forms.
        pattern: /\bordenador(es)?\b/i,
        says: 'a dive computer is "la computadora de buceo", and a desktop is "una computadora". "Ordenador" reads as Spain',
      },
    ],
  },
  {
    id: "parking",
    en: "parking",
    es: "el estacionamiento",
    refuse: [
      {
        locale: "es-ES",
        word: "aparcamiento",
        pattern: /\baparca(mientos?|r)\b/i,
        says: 'parking is "el estacionamiento" ("Estacionamiento: {parking}"). "Aparcamiento" reads as Spain',
      },
    ],
  },
  {
    id: "mobile",
    en: "mobile phone",
    es: "el celular",
    refuse: [
      {
        locale: "es-ES",
        word: "móvil",
        // Word-initial on purpose: `inmóvil` (a barracuda holding still in the field guide) and
        // `automóvil` carry the letters and are not the phone.
        pattern: /\bm[oó]vil(es)?\b/i,
        says: 'a mobile phone is "el celular" ("número de celular", "Celular o fijo"). "Móvil" reads as Spain',
      },
    ],
  },
  {
    id: "add",
    en: "add",
    es: "agregar",
    refuse: [
      {
        locale: "es-ES",
        word: "añadir",
        // Word-initial matching avoids `bañador` (`ñad` occurs inside that valid word).
        pattern: /\bañad/i,
        says: 'adding is "agregar" ("Agregar buzo", "agregado"). "Añadir" reads as Spain',
      },
    ],
  },
  {
    id: "delete",
    en: "Delete",
    es: "Eliminar",
    refuse: [],
    heldBy:
      "the Biome `softDelete` lint rules (`scripts/lint-rules/softDelete*.grit`) refuse Archive, Deactivate and Retire, and archivar and retirar, for a delete (ADR 20260820-every-delete-is-soft)",
  },
  {
    id: "readiness",
    term: "Blocked / Ready",
    en: "Blocked, Ready",
    es: "Bloqueado, Listo",
    refuse: [],
    heldBy:
      "`src/i18n/readiness-labels.ts`, the one place a readiness word is spelled (`readinessStatusText`)",
  },
];
