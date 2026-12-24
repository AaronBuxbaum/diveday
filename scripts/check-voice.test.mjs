import { describe, expect, it } from "vitest";

import {
  addOxfordCommas,
  BRITISH_SPELLINGS,
  ENCRYPTION_ALLOWLIST,
  EXCLAMATION_ALLOWLIST,
  exclamations,
  findTells,
  housePhrases,
  inAPlaceName,
  judgeVoice,
  metadataStrings,
  mirroredPairs,
  oxfordCommas,
  pageOf,
  proseDashes,
  RULES,
  scanBundles,
  straightApostrophes,
  straightDoubleQuotes,
  stringLiterals,
  threeDots,
} from "./check-voice.mjs";

const rules = (value, locale = "en-US") => findTells(value, locale).map((hit) => hit.rule);

describe("the prose em-dash", () => {
  it("catches a dash between two clauses", () => {
    expect(
      rules("Who's booked, who's cleared, who's on the boat — one answer, all day."),
    ).toContain("em-dash");
    expect(rules("No email on file — add one from the roster, then resend.")).toContain("em-dash");
  });

  it("catches a dash in a sentence even when one side is short", () => {
    // "Not a block" is two words, but the string carries a full stop, so it is
    // prose and the dash replaced a colon.
    expect(
      rules("Not a block — plan shallower, or confirm the guide keeps them within limits."),
    ).toContain("em-dash");
  });

  it("catches a double hyphen standing in for one", () => {
    expect(rules("The importer shows every column -- and every row it skipped.")).toContain(
      "em-dash",
    );
  });

  it("reports each dash in a string once", () => {
    expect(proseDashes("A file — not a project — the importer shows what lands.")).toHaveLength(2);
  });

  it("leaves a short label separator alone", () => {
    // Not sentences: a status and its count, a state and its undo hint.
    expect(rules("Boarded — tap again to undo")).toEqual([]);
    expect(rules("Checked in — 2")).toEqual([]);
    expect(rules("Blocked — certification")).toEqual([]);
    expect(rules("Two-Tank Reef — Molasses & French")).toEqual([]);
  });

  it("leaves an en-dash range alone", () => {
    expect(rules("Dive 1 — Molasses Reef, 18 m, 8:05 – 8:47".replace("—", ":"))).toEqual([]);
    expect(rules("Today · 7:30–11:00 AM")).toEqual([]);
  });

  it("leaves a bare dash placeholder alone", () => {
    expect(rules("—")).toEqual([]);
  });
});

describe("the word rules", () => {
  it("catches an intensifier", () => {
    expect(rules("You can see the confirmation actually arrived.")).toContain("filler");
    expect(rules("Some of this is genuinely unsettled.")).toContain("filler");
    expect(rules("It simply works.")).toContain("filler");
  });

  it("does not catch the water lock's literal unlock", () => {
    expect(rules("Hold to unlock")).toEqual([]);
  });

  it("catches a lead-in", () => {
    expect(rules("Here's how to get your file out of EVE yourself.")).toContain("leadIn");
    expect(rules("Rest assured, nothing is lost.")).toContain("leadIn");
  });

  it("does not catch a price locked in today’s number", () => {
    expect(rules("Founding shops lock in today’s price for one year.")).toEqual([]);
  });

  it("reads a contraction spelled either way, so the sweep did not retire a rule", () => {
    // The bundles are all `’` now. A pattern that named only `'` would keep
    // passing its own fixtures and never fire on a real string again.
    for (const value of [
      "Here's how to get your file out of EVE.",
      "Here’s how to get your file out of EVE.",
    ]) {
      expect(rules(value)).toContain("leadIn");
    }
    for (const value of [
      "DiveDay isn't just a booking tool.",
      "DiveDay isn’t just a booking tool.",
    ]) {
      expect(rules(value)).toContain("notJust");
    }
  });

  it("catches the not-just contrast", () => {
    expect(rules("DiveDay isn't just a booking tool.")).toContain("notJust");
    expect(rules("It's more than just a list.")).toContain("notJust");
  });

  it("catches a bare not-just with no article after it", () => {
    // The shape is the tell, whatever follows it: "not just at the base",
    // "not just this one" read the same as "not just a list".
    expect(rules("Scan holes at chest height, not just at the base.")).toContain("notJust");
    expect(rules("That's true at every shop, not just this one.")).toContain("notJust");
  });

  it("leaves a factual scope refusal alone", () => {
    expect(rules("No retail register and no agency sync.")).toEqual([]);
  });

  it("catches the staccato run", () => {
    expect(rules("No setup fee. No per-seat math. No feature tiers.")).toContain("staccato");
  });

  it("leaves two full sentences that happen to start with No alone", () => {
    expect(
      rules(
        "No agency lets software verify a certification automatically. Nothing on this page pretends otherwise.",
      ),
    ).toEqual([]);
  });
});

/**
 * The house apostrophe is `’` (U+2019). This rule is typography rather than a
 * word list, and it is here because Playwright's `getByRole(name)` matches `'`
 * and `’` as different strings while every e2e spec hard-codes the English a
 * user sees — issue #1367, after PR #1365 spent a full CI round on one
 * character.
 */
describe("implementation words on a public page (issue #2104)", () => {
  const publicRules = (value, locale = "en-US", key = "marketing.featurePages.boat.body") =>
    findTells(value, locale, key).map((hit) => hit.rule);

  it.each([
    ["en-US", "Roll calls sync when the phone reconnects."],
    ["en-US", "Everything is synced to the office."],
    ["en-US", "The manifest synchronizes overnight."],
    ["en-US", "Manifests are cached on the phone."],
    ["en-US", "The cache holds two days."],
    ["en-US", "The roll call is fail-closed."],
    ["en-US", "It fails closed, by design. Fail closed."],
    ["en-US", "An offline-first manifest."],
    ["es-ES", "Los pases de lista se sincronizan al volver la señal."],
    ["es-ES", "La sincronización ocurre de noche."],
    ["es-ES", "Los manifiestos quedan en caché en el teléfono."],
    ["es-ES", "La caché guarda dos días."],
  ])("refuses an implementation word (%s): %s", (locale, value) => {
    expect(publicRules(value, locale)).toContain("implementation");
  });

  it.each([
    ["en-US", "Every manifest is encrypted on the phone."],
    ["en-US", "We encrypt it."],
    ["es-ES", "Cada manifiesto va cifrado en el teléfono."],
    ["es-ES", "Los datos están encriptados."],
  ])("refuses encrypted outside the privacy keys (%s): %s", (locale, value) => {
    expect(publicRules(value, locale)).toContain("encryption");
  });

  it("leaves the privacy page's allowlisted keys their encrypted, with a reason each", () => {
    for (const [key, reason] of ENCRYPTION_ALLOWLIST) {
      expect(reason.length).toBeGreaterThan(10);
      expect(publicRules("It is stored encrypted on that phone.", "en-US", key)).toEqual([]);
      expect(publicRules("Se guarda cifrada en ese teléfono.", "es-ES", key)).toEqual([]);
    }
  });

  it("still refuses sync on an allowlisted privacy key", () => {
    const [key] = [...ENCRYPTION_ALLOWLIST.keys()];
    expect(publicRules("It is encrypted and syncs later.", "en-US", key)).toEqual([
      "implementation",
    ]);
  });

  it("leaves API, database and webhooks alone, which the switching guides need", () => {
    expect(
      publicRules("FareHarbor’s API is partner-gated; no webhooks, and the database stays theirs."),
    ).toEqual([]);
  });

  it("leaves words that only look like it alone", () => {
    expect(publicRules("A cachet of trust.")).toEqual([]);
    expect(publicRules("La cifra que pagas no cambia.", "es-ES")).toEqual([]);
    expect(publicRules("Descifra la tabla de mareas.", "es-ES")).toEqual([]);
  });

  it("leaves a staff screen alone, which may name its calendar sync", () => {
    expect(rules("Calendar sync")).toEqual([]);
    expect(findTells("Sincronizar calendario", "es-ES", "settings.calendar.title")).toEqual([]);
  });
});

describe("the house apostrophe", () => {
  it("catches a straight apostrophe in prose", () => {
    expect(rules("That doesn't save.")).toContain("apostrophe");
    expect(rules("Nothing of this diver's is waiting on medical review here.")).toContain(
      "apostrophe",
    );
  });

  it("leaves the curly one alone", () => {
    expect(rules("That didn’t save.")).toEqual([]);
    expect(rules("Record the physician’s answer")).toEqual([]);
  });

  it("leaves an ICU-quoted marker straight, and still reads the prose around it", () => {
    // `'{depth18}'` is a literal a shop types, not a contraction: curly quotes
    // would print and `{depth18}` would then be parsed as a missing argument.
    expect(rules("<marker>'{depth18}'</marker> prints in the diver’s unit")).toEqual([]);
    expect(rules("<marker>'{depth18}'</marker> prints in the diver's unit")).toContain(
      "apostrophe",
    );
  });

  it("leaves the WhatsApp template's escaped placeholders alone", () => {
    expect(rules("Hi! An update from '{{1}}': '{{2}}'")).toEqual([]);
  });

  it("holds every locale to it, including one with no word of its own", () => {
    // Beside `proseDashes` rather than inside `RULES`, so a third language
    // inherits the typography without naming it.
    expect(rules("Premio Readers' Choice", "es-ES")).toContain("apostrophe");
  });

  it("reports one hit per apostrophe, with the words around it", () => {
    expect(straightApostrophes("A diver's card and a shop's day.")).toEqual([
      { rule: "apostrophe", text: "A diver's card" },
      { rule: "apostrophe", text: "a shop's day." },
    ]);
  });
});

describe("the house quotation marks", () => {
  it("catches a straight double quote in prose", () => {
    expect(rules('A "leave a review" link on the recap')).toContain("quote");
    expect(rules('What does "trial" mean right now?')).toContain("quote");
  });

  it("leaves the curly pair alone", () => {
    expect(rules("A \u201cleave a review\u201d link on the recap")).toEqual([]);
    expect(rules("everything between \u201cbooked\u201d and \u201cback at the dock\u201d")).toEqual(
      [],
    );
  });

  /**
   * The apostrophe rule has to strip ICU-quoted spans before it scans, because
   * a straight `'` is what makes `'{depth18}'` a literal. A `"` carries no
   * meaning in ICU, so there is no span where it is required \u2014 which is why
   * this rule has no exemption list and could land at zero.
   */
  it("still reads a value that carries an ICU-quoted marker", () => {
    expect(rules("<marker>'{depth18}'</marker> is \u201cabout 18 meters\u201d")).toEqual([]);
    expect(rules(`<marker>'{depth18}'</marker> is "about 18 meters"`)).toContain("quote");
  });

  it("holds every locale to it \u2014 es-ES is \u201c \u201d, not \xab \xbb", () => {
    // src/i18n/locales/es-ES/README.md settles it: guillemets read as
    // peninsular typesetting. Beside `proseDashes` rather than inside `RULES`,
    // so a third language inherits the typography without naming it.
    expect(rules('\xbfQu\xe9 significa "prueba" ahora mismo?', "es-ES")).toContain("quote");
    expect(rules("\xbfQu\xe9 significa \u201cprueba\u201d ahora mismo?", "es-ES")).toEqual([]);
  });

  it("reports one hit per character, with the words around it", () => {
    expect(straightDoubleQuotes('Its "manifest" is a list.')).toEqual([
      { rule: "quote", text: 'Its"manifest" is' },
      // The closing one's two preceding words are `Its` and `"manifest"`, so
      // its excerpt overlaps the opening one's. That is the apostrophe rule's
      // shape too, and it is what makes both greppable back to the string.
      { rule: "quote", text: 'Its "manifest"is a' },
    ]);
  });
});

describe("the house ellipsis (UX review 2026-10-13, item 38)", () => {
  it("catches three periods in a pending label and a trailing placeholder", () => {
    expect(rules("Saving...")).toContain("ellipsis");
    expect(rules("Guardando...", "es-ES")).toContain("ellipsis");
    expect(rules("your shop, boats, crew, or local diving...")).toContain("ellipsis");
  });

  it("leaves the one-character ellipsis and a sentence's full stop alone", () => {
    expect(rules("Saving\u2026")).toEqual([]);
    expect(rules("Add a diver. Then save.")).toEqual([]);
  });

  it("reports the words around it, so the hit greps back to its string", () => {
    expect(threeDots("Adding... now")).toEqual([{ rule: "ellipsis", text: "Adding...now" }]);
  });
});

describe("American spelling", () => {
  it("catches a British spelling in any case", () => {
    expect(rules("Pick the colour your divers see.")).toContain("spelling");
    expect(rules("Centre the map on the site.")).toContain("spelling");
    expect(rules("BOOKING CANCELLED")).toContain("spelling");
    expect(rules("Rental fins in grey")).toContain("spelling");
  });

  it("reports each British word once, by itself", () => {
    expect(
      findTells("The colour of the centre was grey.", "en-US")
        .filter((hit) => hit.rule === "spelling")
        .map((hit) => hit.text),
    ).toEqual(["colour", "centre", "grey"]);
  });

  it("catches the inflections and the -ise verbs", () => {
    for (const word of [
      "coloured",
      "cancelling",
      "recognised",
      "organisation",
      "enrolment",
      "labelled",
      "metres",
      "judgement",
      "analyse",
      "catalogue",
      "practising",
      "licence",
    ]) {
      expect(rules(`One ${word} here.`), word).toContain("spelling");
    }
  });

  it("leaves the American forms alone", () => {
    expect(rules("Pick the color, center it, and gray it out once canceled.")).toEqual([]);
    expect(rules("Enroll now. Fulfillment, judgment, catalog, license, meters.")).toEqual([]);
  });

  it("leaves words spelled the same in both alone", () => {
    // An -ise rule would refuse these; an -our rule would refuse four, your and hour.
    expect(
      rules("Advise them to exercise, revise the plan, and promise a surprise at four. Your hour."),
    ).toEqual([]);
    expect(rules("A cancellation fee, a dialogue, and the enrolled divers.")).toEqual([]);
    expect(rules("The Greyhound bus leaves from the dock.")).toEqual([]);
  });

  it("does not hold Spanish to English spelling", () => {
    expect(rules("Elige el colour", "es-ES")).not.toContain("spelling");
  });

  it("maps every British form to a different American one", () => {
    for (const [british, american] of BRITISH_SPELLINGS) {
      expect(american, british).not.toBe(british);
      expect(BRITISH_SPELLINGS.has(american), american).toBe(false);
    }
  });
});

/**
 * The prose outside the bundles: course and site templates, demo seeds and
 * export descriptions are string literals in `src/`. The extraction is what
 * needs pinning, since a comment is where British spelling is allowed.
 */
describe("source literals", () => {
  it("reads every quote style and skips comments", () => {
    const source = [
      "// centre the chip",
      "/* the colour token */",
      'const a = "Strobe light and colour";',
      "const b = 'Grey reef';",
      "const c = `A ${name} was cancelled`;",
    ].join("\n");
    expect(stringLiterals(source)).toEqual([
      "Strobe light and colour",
      "Grey reef",
      "A   was cancelled",
    ]);
  });

  it("does not read a URL's slashes as a comment", () => {
    expect(stringLiterals('const u = "https://example.com/colour"; const v = "a b";')).toEqual([
      "https://example.com/colour",
      "a b",
    ]);
  });

  it("steps over a regex literal that holds a quote", () => {
    expect(stringLiterals('const r = /[\'’]/g; const s = "two words";')).toEqual(["two words"]);
  });

  it("leaves a tagged template alone, because it is a query", () => {
    expect(stringLiterals("sql`status <> 'cancelled'`; const s = \"a b\";")).toEqual(["a b"]);
  });
});

describe("the exclamation mark in a diver's message (ideas item 24)", () => {
  it("catches the closing mark, and the opening one in Spanish", () => {
    expect(exclamations("See you on the boat!").map((hit) => hit.rule)).toEqual(["exclamation"]);
    expect(exclamations("¡Nos vemos en el barco!")).toHaveLength(2);
  });

  it("leaves a plain sentence alone", () => {
    expect(exclamations("See you on the boat.")).toEqual([]);
  });

  it("exempts only the WhatsApp template body Meta reviews and the review a sample diver types", () => {
    expect([...EXCLAMATION_ALLOWLIST]).toEqual([
      "notifications.whatsappTemplate.body",
      "fallback.recap.reviewText",
    ]);
    expect(exclamations("Hi! An update", "notifications.whatsappTemplate.body")).toEqual([]);
    expect(exclamations("Hi! An update", "notifications.sms.recap")).toHaveLength(1);
  });

  it("finds none left in the diver bundles", async () => {
    const { details } = await scanBundles();
    const hits = [...details.entries()].flatMap(([file, found]) =>
      found.filter((hit) => hit.rule === "exclamation").map((hit) => `${file} ${hit.key}`),
    );
    expect(hits).toEqual([]);
  });
});

describe("locales", () => {
  it("names a word list for every locale the bundles carry", () => {
    expect(Object.keys(RULES).sort()).toEqual(["en-US", "es-ES"]);
  });

  it("holds Spanish to its own list", () => {
    expect(rules("Puedes ver que la confirmación llegó realmente.", "es-ES")).toContain("filler");
    expect(rules("Sin cuota de alta. Sin cálculos por plaza.", "es-ES")).toContain("staccato");
    expect(rules("Un precio único — {price} {cadence}. Sin comisión.", "es-ES")).toContain(
      "em-dash",
    );
  });

  it("refuses a locale with no rules", () => {
    expect(() => findTells("Bonjour", "fr-FR")).toThrow(/no voice rules/);
  });
});

/**
 * A route's `metadata` block is English literals by design — one canonical
 * URL, one `<head>`, no locale in the path — so it never reaches a message
 * bundle and never reached this guard until issue #1317. Those literals are
 * the search snippet and the link-preview card: where a reader meets the voice
 * before they meet the page.
 *
 * What these tests are really about is the *extraction*, because the rules
 * themselves are already covered above. A scan that quietly stopped finding
 * strings would report a clean tree forever, and one that found `description:`
 * anywhere in a 900-line route file would report hits in props and schemas
 * that nobody can remove.
 */
describe("route metadata", () => {
  const found = (source) => metadataStrings(source).map((hit) => hit.value);

  it("takes title and description out of an exported metadata object", () => {
    expect(
      found(`export const metadata: Metadata = {
        title: "Pricing — DiveDay",
        description: "One flat price for the dive shop.",
        alternates: { canonical: "/pricing" },
      };`),
    ).toEqual(["Pricing — DiveDay", "One flat price for the dive shop."]);
  });

  it("reaches the nested openGraph and twitter cards, which are separate literals", () => {
    // The page restates both rather than letting them inherit, so a shared
    // link never unfurls with the site-level words — which means a tell has to
    // be fixed in each of them and the count has to say so.
    expect(
      found(`export const metadata: Metadata = {
        title: "A — DiveDay",
        openGraph: { title: "B — DiveDay", description: "Second." },
        twitter: { title: "C — DiveDay", description: "Third." },
      };`),
    ).toEqual(["A — DiveDay", "B — DiveDay", "Second.", "C — DiveDay", "Third."]);
  });

  it("reads a generateMetadata function too", () => {
    expect(
      found(`export async function generateMetadata(): Promise<Metadata> {
        return { title: "Check-in — DiveDay" };
      }`),
    ).toEqual(["Check-in — DiveDay"]);
  });

  it("ignores a description that is not in a metadata block", () => {
    // The reason this walks braces rather than grepping the file: a route
    // renders components and declares schemas, and both use these words.
    expect(
      found(`export const metadata = { title: "Real — DiveDay" };
        const schema = z.object({ description: z.string() });
        export default function Page() {
          return <Chart title="Not metadata" description="Nor is this one, obviously." />;
        }`),
    ).toEqual(["Real — DiveDay"]);
  });

  it("skips a template literal built from data", () => {
    // `${shop.name} — DiveDay` is a shop's own name beside a label, not
    // DiveDay's prose, and a translated half is already covered in the bundle
    // it lives in.
    expect(
      found("export const metadata = { title: `${shop.name} — DiveDay`, description: `Static.` };"),
    ).toEqual(["Static."]);
  });

  it("unescapes a quote so the value measures the same either way", () => {
    expect(found(`export const metadata = { description: "A shop\\'s day." };`)).toEqual([
      "A shop's day.",
    ]);
  });

  it("leaves the page-name title separator alone", () => {
    // The shape every marketing route uses. One side is the site name, so it
    // is a label rather than the two-clause pivot the rule is for — the same
    // reason "Boarded — tap again to undo" passes above. No special case in
    // the guard; the clause-length rule already gets this right.
    for (const title of [
      "Who we are — DiveDay",
      "Pricing — one flat price per shop | DiveDay",
      "DiveDay — a calmer way to run a dive day",
      "Dive shop software for the whole dive day — DiveDay",
    ]) {
      expect(rules(title)).toEqual([]);
    }
  });

  it("catches a prose em-dash in a description, which is the thing it is for", () => {
    expect(
      rules("Bookings, waivers and manifests — everything the day needs, in one place."),
    ).toContain("em-dash");
  });

  it("catches a straight apostrophe in a description, escaped or not", () => {
    // A route's literals never reach a bundle, so the same typography rule has
    // to find them here or `/privacy` and `/product` drift back on the next
    // edit. Both spellings of the escape measure the same.
    for (const value of found(
      `export const metadata = { title: "A shop\\'s day", description: "What DiveDay stores on a shop's behalf." };`,
    )) {
      expect(rules(value)).toContain("apostrophe");
    }
  });
});

describe("the four shapes (2026-09-24)", () => {
  const shapes = (value, key = "marketing.home.x") =>
    findTells(value, "en-US", key).map((hit) => hit.rule);

  it("catches a pair that opens both halves the same way", () => {
    expect(shapes("Nothing gets asked twice and nothing gets missed once.")).toContain(
      "mirrored-pair",
    );
    expect(
      shapes("The demo is the sample shop, with nothing to import and nothing to undo."),
    ).toContain("mirrored-pair");
  });

  it("catches a pair that closes both halves the same way", () => {
    expect(shapes("Records come in with a file and leave with a button.")).toContain(
      "mirrored-pair",
    );
    expect(
      mirroredPairs("One readiness list, read at the desk and again at the dock."),
    ).toHaveLength(1);
  });

  it("leaves a factual pair alone", () => {
    expect(shapes("There is no setup fee and no annual contract.")).not.toContain("mirrored-pair");
    expect(
      shapes(
        "Payments run through your own Stripe account, and roll call runs on a phone with no signal.",
      ),
    ).not.toContain("mirrored-pair");
  });

  it("leaves a list of two things that both start with an article alone", () => {
    expect(
      shapes("A wait list that fills a freed seat, and a last-minute list divers join."),
    ).not.toContain("mirrored-pair");
    expect(
      shapes(
        "Una lista de espera que llena la plaza, y una lista de última hora.",
        "marketing.home.x",
      ),
    ).not.toContain("mirrored-pair");
  });

  it("catches a list of three that opens every item the same way", () => {
    expect(shapes("Paper never crashes, never logs you out, and never needs five taps.")).toContain(
      "anaphoric-triplet",
    );
    expect(
      shapes("We hold them to run the product: not to sell, not to train anything, not to share."),
    ).toContain("anaphoric-triplet");
  });

  it("leaves a list of things alone, whatever opens each item", () => {
    for (const value of [
      "A whiteboard, a clipboard, a spreadsheet somebody updates by hand, and a handful of apps.",
      "There is no setup fee, no contract, and no card.",
      "Your colour, your typeface, your cover photo, your badges, the year you opened.",
      "Multi-day departures with one roster, one waiver, one crew.",
      "Do not use it to store data you may not hold, to send messages nobody agreed to, or to reach another tenant.",
    ]) {
      expect(shapes(value), value).not.toContain("anaphoric-triplet");
    }
  });

  it("catches the short last sentence after a long one", () => {
    expect(
      shapes(
        "Roll call keeps going when the signal does not, then checks itself when service returns. Nothing is lost.",
      ),
    ).toContain("tag-sentence");
    expect(
      shapes("Review it, fix any flagged rows, and import for real. It takes one sitting."),
    ).toContain("tag-sentence");
  });

  it("leaves a short sentence alone when it is not the tag", () => {
    // Mid-paragraph, it is speech; last but carrying a number, a placeholder
    // or an arrow, it is a fact or a control; after a short sentence, it is
    // two labels.
    for (const value of [
      "The whiteboard stays because it has never once crashed on anybody. That’s the bar. If the crew would rather reach for the marker, the screen isn’t good enough yet.",
      "Everything the product does is in the price, and the pricing page lists it. Locked for 2 years.",
      "A real person on the DiveDay team reads whatever you send. Email {email} anytime.",
      "Open the demo. See it.",
      "Twelve divers, five rental kits, twenty-four tanks, and the crew note. 3 spots left.",
    ]) {
      expect(shapes(value), value).not.toContain("tag-sentence");
    }
  });

  it("applies the shapes only to the public pages' strings", () => {
    const tag =
      "Roll call keeps going when the signal does not, then checks itself when service returns. Nothing is lost.";
    expect(shapes(tag, "manifest.rollCall.hint")).not.toContain("tag-sentence");
    expect(shapes(tag, "marketing.product.dockNote1")).toContain("tag-sentence");
    expect(shapes(tag, "switching.hub.previewNote1")).toContain("tag-sentence");
    expect(shapes(tag, "metadata.description")).toContain("tag-sentence");
    expect(shapes(tag, "account.onboard.errors.signinFailed")).not.toContain("tag-sentence");
    // And with no key at all, a caller measures words and typography only.
    expect(findTells(tag, "en-US").map((hit) => hit.rule)).not.toContain("tag-sentence");
  });

  it("catches a phrase repeated on three pages, and names them", () => {
    const hits = housePhrases(
      [
        { key: "marketing.home.a", value: "The export works from day one of a trial." },
        { key: "marketing.pricing.b", value: "Your records are exportable from day one." },
        { key: "marketing.about.c", value: "The button is there from day one." },
      ],
      "en-US",
    );
    expect(hits).toEqual([
      {
        key: "“from day one”",
        rule: "house-phrase",
        text: "marketing.about, marketing.home, marketing.pricing",
      },
    ]);
  });

  it("counts a page once, and two pages are not a house phrase", () => {
    expect(
      housePhrases(
        [
          { key: "marketing.home.a", value: "The export works from day one." },
          { key: "marketing.home.b", value: "The export works from day one." },
          { key: "marketing.pricing.c", value: "The export works from day one." },
        ],
        "en-US",
      ),
    ).toEqual([]);
  });

  it("leaves the shared namespaces, the names of things, and stopword runs out of it", () => {
    expect(
      housePhrases(
        [
          // Rendered on every page by design.
          { key: "marketing.common.demoNote", value: "The demo opens a working sample shop." },
          { key: "marketing.featureChrome.a", value: "The demo opens a working sample shop." },
          { key: "switching.common.b", value: "The demo opens a working sample shop." },
          { key: "marketing.guides.shared.c", value: "The demo opens a working sample shop." },
          // The name of a thing, on three pages.
          { key: "marketing.home.d", value: "Open the live demo." },
          { key: "marketing.pricing.e", value: "Walk the live demo." },
          { key: "marketing.about.f", value: "Read the live demo." },
          // Fewer than two content words, on three pages.
          { key: "marketing.home.g", value: "It is in the price, and that is the end of it." },
          { key: "marketing.pricing.h", value: "It is in the price, and that is the end of it." },
          { key: "marketing.about.i", value: "It is in the price, and that is the end of it." },
          // A conjunction ends a phrase: two names, not one three-word phrase.
          { key: "marketing.home.j", value: "Rental sizes and certification records land." },
          { key: "marketing.pricing.k", value: "Rental sizes and certification records arrive." },
          { key: "marketing.about.l", value: "Rental sizes and certification records import." },
          // Product screens are never compared.
          { key: "manifest.a", value: "Wet hands and one bar of signal." },
          { key: "checkIn.b", value: "Wet hands and one bar of signal." },
          { key: "today.c", value: "Wet hands and one bar of signal." },
        ],
        "en-US",
      ),
    ).toEqual([]);
  });

  it("treats the five competitor guides as one page", () => {
    expect(
      housePhrases(
        [
          {
            key: "marketing.guides.eve.note2",
            value: "Your column headings do not have to match.",
          },
          {
            key: "marketing.guides.rezdy.note2",
            value: "Your column headings do not have to match.",
          },
          {
            key: "marketing.guides.fareharbor.note2",
            value: "Your column headings do not have to match.",
          },
        ],
        "en-US",
      ),
    ).toEqual([]);
    expect(pageOf("marketing.guides.eve.heroLede")).toBe("guides");
    expect(pageOf("marketing.guides.shared.cutover.intro")).toBeNull();
    expect(pageOf("switching.spreadsheet.title")).toBe("switching.spreadsheet");
    expect(pageOf("account.onboard.priceNote")).toBe("onboard");
    expect(pageOf("manifest.rollCall.title")).toBeNull();
    expect(pageOf("marketing.featurePages.waivers.lede")).toBe("featurePage.waivers");
    expect(pageOf("marketing.featurePages.rentalGear.faq1A")).toBe("featurePage.rentalGear");
    expect(pageOf("marketing.featureChrome.stepsTitle")).toBeNull();
  });

  it("holds Spanish to the same shapes with its own stopwords", () => {
    expect(
      findTells(
        "Nada se pregunta dos veces y nada se pierde una vez.",
        "es-ES",
        "marketing.home.x",
      ).map((hit) => hit.rule),
    ).toContain("mirrored-pair");
    expect(
      housePhrases(
        [
          { key: "marketing.home.a", value: "Desde el primer día de la prueba." },
          { key: "marketing.pricing.b", value: "Desde el primer día de la prueba." },
          { key: "marketing.about.c", value: "Desde el primer día de la prueba." },
        ],
        "es-ES",
      ),
    ).toEqual([]);
    expect(() => housePhrases([], "fr-FR")).toThrow(/stopword/);
  });
});

describe("the Oxford comma", () => {
  const missing = (value, key = "") => oxfordCommas(value, key).map((tell) => tell.text);

  it("names a list of three that skips the comma before its conjunction", () => {
    expect(missing("Bookings, forms and trip details stay together.")).toEqual([", forms and"]);
    expect(missing("Search by name, phone or email.")).toEqual([", phone or"]);
    expect(missing("Revenue, bookings, seat fill and tips")).toEqual([", seat fill and"]);
    expect(findTells("Export, import and backups", "en-US").map((tell) => tell.rule)).toContain(
      "oxford-comma",
    );
  });

  it("names a list of three participles, and leaves a pair of them alone", () => {
    expect(missing("Every diver booked, signed, checked and accounted for")).toEqual([
      ", checked and",
    ]);
    expect(missing("The importer brings it across, dated and marked imported.")).toEqual([]);
  });

  it("accepts a list that has it", () => {
    expect(missing("Bookings, forms, and trip details stay together.")).toEqual([]);
    expect(missing("Export, import, backups, and integrations")).toEqual([]);
  });

  it("leaves a pair, two verbs, a clause opener, and a name alone", () => {
    expect(missing("Every diver aboard, signal or not")).toEqual([]);
    expect(missing("Starter pages from PADI, SSI, or SDI, copied in and made yours")).toEqual([]);
    expect(
      missing("If you prepare the trip in DiveDay, staff create it and add the divers."),
    ).toEqual([]);
    expect(missing("In January 1998, Tom and Eileen went out.")).toEqual([]);
    expect(missing("Sunk upright, so stay outside and watch.")).toEqual([]);
    expect(missing("West Caicos, Turks and Caicos")).toEqual([]);
    expect(
      missing("{count, plural, one {a diver and a guide} other {# divers and guides}}"),
    ).toEqual([]);
  });

  it("leaves paired phrases and negated verbs alone", () => {
    expect(missing("Keep nothing dangling, do not chase or touch, stay together.")).toEqual([]);
    expect(missing("Look, but do not touch or take anything.")).toEqual([]);
    expect(missing("Stay calm, never chase or touch the animal.")).toEqual([]);
    expect(missing("Keep your distance, with no chasing or touching, group together.")).toEqual([]);
    expect(missing("Looking up now and then, and ascending.")).toEqual([]);
    expect(missing("Diabetes, either drug or diet controlled")).toEqual([]);
    expect(missing("Follow the ridge, north or south along the edge.")).toEqual([]);
    expect(missing("Open Gulf, so current and visibility vary.")).toEqual([]);
    expect(missing("Eagle rays, southern stingrays, and squid pass along the wall.")).toEqual([]);
  });

  it("still names the list that follows a negated pair", () => {
    expect(
      missing("Keep nothing dangling, do not chase or touch, stay together and follow the crew"),
    ).toEqual([", stay together and"]);
    expect(missing("Never chase, touch or reach for a shark")).toEqual([", touch or"]);
  });

  it("is English only", () => {
    expect(
      findTells("Reservas, formularios y detalles del viaje", "es-ES").map((t) => t.rule),
    ).not.toContain("oxford-comma");
  });

  it("puts the comma back where the check finds it missing", () => {
    expect(addOxfordCommas("Bookings, forms and trip details")).toBe(
      "Bookings, forms, and trip details",
    );
  });

  it("skips a value its key exempts", () => {
    expect(missing("a, b and c", "main.profile.heroHint")).toEqual([]);
  });
});

describe("a file with a tell", () => {
  const hits = [{ key: "literal", rule: "spelling", text: "colour" }];

  it("fails whatever comment the file carries, and a file with none is quiet", () => {
    const file = "src/content/x.ts";
    expect(judgeVoice(new Map([[file, 1]]), new Map([[file, hits]]))).toEqual([
      expect.stringContaining("[spelling]  colour"),
    ]);
    expect(judgeVoice(new Map(), new Map())).toEqual([]);
  });

  it("knows a British word inside a place's name from the same word in a sentence", () => {
    const named = (value, word) => inAPlaceName(value, value.indexOf(word), word);
    expect(named("Eleuthera and Harbour Island", "Harbour")).toBe(true);
    expect(named("Grey Ghost", "Grey")).toBe(true);
    expect(named("The Old Harbour", "Harbour")).toBe(true);
    expect(named("Harbour lights show the way in", "Harbour")).toBe(false);
    expect(named("A grey Angelfish", "grey")).toBe(false);
    expect(named("The Colour of the reef", "Colour")).toBe(false);
    expect(named("Favourite Bonaire dives", "Favourite")).toBe(false);
  });
});
