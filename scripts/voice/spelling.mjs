/**
 * American spelling (H-20261006-english-we-spell). Every British form is listed whole, not
 * matched by suffix: `-ise` would refuse *advise* and `-our` would refuse *four*. Left alone:
 * *cancellation*, *dialogue*, *glamour*, *enrolled*, *enrolling*, and identifiers such as the
 * `cancelled` booking status.
 */
function britishSpellings() {
  const map = new Map();
  const add = (british, american) => map.set(british, american);
  // -our → -or, with the inflections and compounds the copy reaches for.
  const our = {
    colour: ["s", "ed", "ing", "ful", "fully", "less", "way", "ways"],
    discolour: ["", "s", "ed", "ing", "ation"],
    recolour: ["", "s", "ed", "ing"],
    multicolour: ["", "ed"],
    watercolour: ["", "s"],
    favour: ["s", "ed", "ing", "able", "ably", "ite", "ites", "itism"],
    unfavour: ["able", "ably"],
    behaviour: ["s", "al", "ally"],
    misbehaviour: [""],
    honour: ["s", "ed", "ing", "able", "ably"],
    dishonour: ["", "s", "ed", "able"],
    neighbour: ["s", "ing", "hood", "hoods", "ly"],
    harbour: ["s", "ed", "ing", "master", "masters", "side", "front"],
    flavour: ["s", "ed", "ing", "ful", "less"],
    labour: ["s", "ed", "ing", "er", "ers"],
    rumour: ["s", "ed"],
    humour: ["s", "ed", "less"],
    endeavour: ["s", "ed", "ing"],
    armour: ["s", "ed", "y"],
    odour: ["s", "less"],
    vapour: ["s"],
    parlour: ["s"],
    rigour: [""],
    vigour: [""],
    savour: ["s", "ed", "ing", "y"],
    clamour: ["s", "ed", "ing"],
    candour: [""],
    splendour: ["s"],
    saviour: ["s"],
  };
  for (const [root, suffixes] of Object.entries(our)) {
    const american = root.replace(/our$/, "or");
    for (const suffix of ["", ...suffixes]) add(root + suffix, american + suffix);
  }
  // -re → -er.
  for (const root of [
    "centre",
    "metre",
    "kilometre",
    "centimetre",
    "millimetre",
    "litre",
    "millilitre",
    "theatre",
    "fibre",
    "calibre",
    "sombre",
    "lustre",
    "meagre",
    "spectre",
    "sabre",
    "manoeuvre",
  ]) {
    const american = root === "manoeuvre" ? "maneuver" : `${root.slice(0, -2)}er`;
    add(root, american);
    add(`${root}s`, `${american}s`);
  }
  for (const [british, american] of [
    ["centred", "centered"],
    ["centring", "centering"],
    ["centrepiece", "centerpiece"],
    ["centrepieces", "centerpieces"],
    ["off-centre", "off-center"],
    ["fibreglass", "fiberglass"],
    ["manoeuvred", "maneuvered"],
    ["manoeuvring", "maneuvering"],
    ["manoeuvrable", "maneuverable"],
  ])
    add(british, american);
  // -ise / -isation → -ize / -ization, for verbs that take -ize in US English.
  // Never a word that is -ise in both (advise, exercise, promise, revise…).
  const ize =
    "agon anonym apolog author capital categor central character colon critic crystall custom digit emphas energ equal familiar fantas final fossil general global harmon hospital ideal immun incentiv industrial initial item jeopard legal local maxim memor minim mobil modern monet moral natural neutral normal optim organ patron penal personal polar popular priorit public random rational real recogn regular revolution sanit satir scrutin sensit serial social special stabil standard steril subsid summar symbol sympath synchron tantal terror theor trivial util vandal visual vulcan weather canonical computer".split(
      " ",
    );
  for (const stem of ize) {
    for (const [b, a] of [
      ["ise", "ize"],
      ["ised", "ized"],
      ["ises", "izes"],
      ["ising", "izing"],
      ["isation", "ization"],
      ["isations", "izations"],
      ["iser", "izer"],
      ["isers", "izers"],
      ["isable", "izable"],
    ]) {
      add(stem + b, stem + a);
    }
  }
  for (const stem of [
    "unrecogn",
    "unorgan",
    "reorgan",
    "decentral",
    "desensit",
    "unauthor",
    "unreal",
    "reprior",
    "uncategor",
    "unstandard",
    "unoptim",
    "uncustom",
    "unsanit",
  ]) {
    for (const [b, a] of [
      ["ised", "ized"],
      ["isable", "izable"],
      ["ise", "ize"],
      ["ises", "izes"],
      ["ising", "izing"],
      ["isation", "ization"],
    ]) {
      add(stem + b, stem + a);
    }
  }
  // -yse → -yze.
  for (const stem of ["analy", "paraly", "cataly", "dialy"]) {
    for (const [b, a] of [
      ["se", "ze"],
      ["sed", "zed"],
      ["ses", "zes"],
      ["sing", "zing"],
      ["ser", "zer"],
      ["sers", "zers"],
    ]) {
      add(stem + b, stem + a);
    }
  }
  // A doubled l before -ed/-ing/-er where US English keeps it single.
  for (const root of [
    "cancel",
    "travel",
    "label",
    "model",
    "level",
    "signal",
    "fuel",
    "dial",
    "channel",
    "tunnel",
    "counsel",
    "total",
    "equal",
    "rival",
    "marshal",
    "pedal",
    "jewel",
    "shovel",
    "snorkel",
    "panel",
    "quarrel",
    "marvel",
    "initial",
    "unlabel",
    "unrival",
    "relabel",
    "remodel",
  ]) {
    for (const suffix of ["ed", "ing", "er", "ers", "ings"])
      add(`${root}l${suffix}`, `${root}${suffix}`);
  }
  for (const [british, american] of [
    ["counsellor", "counselor"],
    ["counsellors", "counselors"],
    ["marvellous", "marvelous"],
    ["marvellously", "marvelously"],
    ["jewellery", "jewelry"],
    ["woollen", "woolen"],
    // A single l where US English doubles it.
    ["enrol", "enroll"],
    ["enrols", "enrolls"],
    ["enrolment", "enrollment"],
    ["enrolments", "enrollments"],
    ["fulfil", "fulfill"],
    ["fulfils", "fulfills"],
    ["fulfilment", "fulfillment"],
    ["fulfilments", "fulfillments"],
    ["instalment", "installment"],
    ["instalments", "installments"],
    ["skilful", "skillful"],
    ["skilfully", "skillfully"],
    ["wilful", "willful"],
    ["wilfully", "willfully"],
    ["distil", "distill"],
    ["distils", "distills"],
    ["instil", "instill"],
    ["instils", "instills"],
    // -ce → -se, and the noun/verb pair US English spells one way.
    ["licence", "license"],
    ["licences", "licenses"],
    ["licenced", "licensed"],
    ["defence", "defense"],
    ["defences", "defenses"],
    ["offence", "offense"],
    ["offences", "offenses"],
    ["pretence", "pretense"],
    ["practise", "practice"],
    ["practised", "practiced"],
    ["practises", "practices"],
    ["practising", "practicing"],
    // -ogue → -og.
    ["catalogue", "catalog"],
    ["catalogues", "catalogs"],
    ["catalogued", "cataloged"],
    ["cataloguing", "cataloging"],
    ["analogue", "analog"],
    ["analogues", "analogs"],
    // Single words.
    ["grey", "gray"],
    ["greys", "grays"],
    ["greyed", "grayed"],
    ["greying", "graying"],
    ["greyish", "grayish"],
    ["greyer", "grayer"],
    ["judgement", "judgment"],
    ["judgements", "judgments"],
    ["acknowledgement", "acknowledgment"],
    ["acknowledgements", "acknowledgments"],
    ["ageing", "aging"],
    ["sceptic", "skeptic"],
    ["sceptical", "skeptical"],
    ["scepticism", "skepticism"],
    ["mould", "mold"],
    ["moulds", "molds"],
    ["mouldy", "moldy"],
    ["moulded", "molded"],
    ["aluminium", "aluminum"],
    ["cheque", "check"],
    ["cheques", "checks"],
    ["tyre", "tire"],
    ["tyres", "tires"],
    ["plough", "plow"],
    ["cosy", "cozy"],
    ["aeroplane", "airplane"],
    ["aeroplanes", "airplanes"],
    ["programme", "program"],
    ["programmes", "programs"],
    ["artefact", "artifact"],
    ["artefacts", "artifacts"],
    ["whilst", "while"],
    ["amongst", "among"],
    ["learnt", "learned"],
    ["spelt", "spelled"],
    ["spilt", "spilled"],
    ["towards", "toward"],
    ["focussed", "focused"],
    ["focussing", "focusing"],
    ["orientated", "oriented"],
    ["storey", "story"],
    ["storeys", "stories"],
    ["kerb", "curb"],
    ["pyjamas", "pajamas"],
    ["moustache", "mustache"],
    ["enquire", "inquire"],
    ["enquired", "inquired"],
    ["enquires", "inquires"],
    ["enquiring", "inquiring"],
    ["enquiry", "inquiry"],
    ["enquiries", "inquiries"],
    ["maths", "math"],
  ])
    add(british, american);
  return map;
}

export const BRITISH_SPELLINGS = britishSpellings();

export const BRITISH_PATTERN = new RegExp(
  `(?<![\\p{L}\\p{N}_])(?:${[...BRITISH_SPELLINGS.keys()]
    .sort((a, b) => b.length - a.length)
    .join("|")})(?![\\p{L}\\p{N}_])`,
  "giu",
);
