import path from "node:path";
import { describe, expect, it } from "vitest";

import { EXEMPT_FILE, findCopy, looksLikeCopy, SCANS } from "./check-copy.mjs";

/**
 * This check is a **full gate** over `src/app` and `src/components`: any
 * hard-coded copy under those roots fails it. That makes the failure mode of a too-broad exclusion a green
 * run — nothing to notice, and the repository's main defence against
 * untranslated copy quietly off.
 *
 * So every rule is pinned in both directions: the syntax it must excuse, and
 * whether a real sentence survives it. Three of those answers came back wrong,
 * and were recorded here as measurements rather than quietly fixed — issue
 * #1130 asked for the heuristic under test *as it stands*, on the grounds that
 * a rule change with a test beside it is a different and easier commit.
 *
 * That commit is #1258, and it landed on 2026-09-02: all three rules are now
 * anchored to the construct each was added for, and the three expectations that
 * read MEASURED, NOT DESIRED have flipped. Nothing is pinned against its
 * intent any more — if a rule here excuses a sentence, that is a bug rather
 * than a note.
 */

const texts = (source, isTsx = true) => findCopy(source, { isTsx }).map((hit) => hit.text);

describe("looksLikeCopy — a ternary's head is code", () => {
  /**
   * An arrow whose body is a ternary over JSX puts `row.editor ? (` between a
   * `>` and the next `<`. The property-access rule's guard against sentence
   * punctuation read the ternary's `? ` as a question mark, so the scan reported
   * it as copy (issue #1864).
   */
  it("excuses an identifier or member expression feeding a ternary", () => {
    expect(looksLikeCopy("row.editor ? (")).toBe(false);
    expect(looksLikeCopy("row.editor ?(")).toBe(false);
    expect(looksLikeCopy("open ? (")).toBe(false);
    expect(looksLikeCopy("trip.crew.lead?")).toBe(false);
  });

  it("still reports a question and a sentence that runs on", () => {
    expect(looksLikeCopy("Ready to dive?")).toBe(true);
    expect(looksLikeCopy("Ready to dive? (")).toBe(true);
    expect(looksLikeCopy("Check the trip. Then")).toBe(true);
    expect(looksLikeCopy("Dive?")).toBe(true);
  });

  it("does not report the arrow-ternary shape in a component", () => {
    const source = `export function Rows({ rows }) {
  return (
    <ul>
      {rows.map((row) =>
        row.editor ? (
          <Editor row={row} />
        ) : (
          <Plain row={row} />
        ),
      )}
    </ul>
  );
}`;
    expect(texts(source)).toEqual([]);
  });
});

describe("looksLikeCopy — an emoji is a word", () => {
  /**
   * The letters test is what a value passes to count as prose, and a glyph has
   * none — so `"💡 "`, sitting in JSX beside a translated label, rode through a
   * full sweep of `src/app`, `src/components` and `src/features` and reached
   * the demo banner, the first surface a prospect sees (issue #1858). Turning
   * the rule on found two more the same day, in `StaffPreviewBar` and
   * `WaterLocker`.
   */
  it("reports a glyph standing on its own, which is how three of them shipped", () => {
    expect(looksLikeCopy("💡 ")).toBe(true);
    expect(looksLikeCopy("👁 ")).toBe(true);
    expect(looksLikeCopy("🌧️")).toBe(true);
    expect(looksLikeCopy("Claimed ✅")).toBe(true);
  });

  /**
   * The length floor above the letters test is about identifiers, not glyphs,
   * and a lone BMP emoji is a single UTF-16 unit — so testing it first ate
   * exactly the strings this rule was added for (`sourcery-ai` on #1943).
   */
  it("reports a glyph that is the whole string, which the length floor used to eat", () => {
    for (const glyph of ["✅", "❌", "⭐", "🎉", "💡"]) {
      expect(looksLikeCopy(glyph), glyph).toBe(true);
    }
    // And the floor still does its own job on a one-character identifier.
    expect(looksLikeCopy("a")).toBe(false);
    expect(looksLikeCopy("|")).toBe(false);
  });

  /**
   * **The half that decides whether the rule survives.** The blocks next to the
   * emoji planes are ordinary typography here, and a guard that cried wolf over
   * them would be switched off within a week: `→` ends 246 links, `★` is the
   * rating's own data ink, `✓` and `✦` are marks the roll call draws with, and
   * `⚓` and `☀` are characters a person would reach for as punctuation.
   */
  it("leaves the marks and arrows the app draws with alone", () => {
    for (const mark of ["→", "←", "↗", "↵", "★", "✓", "✦", "⚓", "☀", "·", "—"]) {
      expect(looksLikeCopy(mark), mark).toBe(false);
    }
    // And the same characters inside real prose still report, for the letters.
    expect(looksLikeCopy("Read the briefing →")).toBe(true);
  });
});

describe("looksLikeCopy — prose still reports", () => {
  it("takes an ordinary sentence", () => {
    expect(looksLikeCopy("Ready to dive?")).toBe(true);
    expect(looksLikeCopy("Book now")).toBe(true);
    expect(looksLikeCopy("No answer needs physician sign-off")).toBe(true);
  });

  it("takes a sentence whose punctuation ends a clause", () => {
    // The property-access rule is suppressed by sentence punctuation, which is
    // what keeps "Sorry. Something broke." from reading as `foo.bar`.
    expect(looksLikeCopy("Everyone is home. Close the day out.")).toBe(true);
  });

  // Pinned as it stands, and it is a deliberate under-report: the
  // bare-identifier rule cannot tell the button label "Go" from the variable
  // `go`, and this scanner is tuned to miss rather than to block unrelated
  // work. A single word with no space never reports.
  it("misses a single word with no space, identifier or label alike", () => {
    expect(looksLikeCopy("Go")).toBe(false);
    expect(looksLikeCopy("shopSlug")).toBe(false);
    expect(looksLikeCopy("Ready")).toBe(false);
  });
});

describe("looksLikeCopy — syntax the >…< window straddles does not", () => {
  it("excuses operators and template holes", () => {
    expect(looksLikeCopy("a && b")).toBe(false);
    expect(looksLikeCopy("first || second")).toBe(false);
    expect(looksLikeCopy("value => other")).toBe(false);
    expect(looksLikeCopy("left === right")).toBe(false);
    expect(looksLikeCopy("left !== right")).toBe(false);
    expect(looksLikeCopy("trip?.name")).toBe(false);
    expect(looksLikeCopy(`total $\{amount} due`)).toBe(false);
  });

  it("excuses a ternary", () => {
    expect(looksLikeCopy("ready ? yes : no")).toBe(false);
  });

  it("excuses property access and a call", () => {
    expect(looksLikeCopy("trip.waiverComplete")).toBe(false);
    expect(looksLikeCopy("formatDate()")).toBe(false);
  });

  it("excuses a bare identifier, a slug, a path and an entity", () => {
    expect(looksLikeCopy("shopSlug")).toBe(false);
    expect(looksLikeCopy("blue-mantis")).toBe(false);
    expect(looksLikeCopy("./relative/path")).toBe(false);
    expect(looksLikeCopy("#anchor")).toBe(false);
    expect(looksLikeCopy("@handle")).toBe(false);
    expect(looksLikeCopy("&nbsp;")).toBe(false);
  });

  it("excuses a `name: Type` annotation left by a generic", () => {
    expect(looksLikeCopy("shopId: ShopId")).toBe(false);
  });

  it("excuses the next operand of a type intersection between two generics", () => {
    expect(looksLikeCopy(" & Pick")).toBe(false);
    expect(looksLikeCopy(" &\n  Pick")).toBe(false);
    expect(texts('type In = Pick<Seat, "arrival"> & Pick<Lines, "reasonLines">;', true)).toEqual(
      [],
    );
    // A sentence that opens on an ampersand is still a sentence.
    expect(looksLikeCopy("& More to come")).toBe(true);
  });

  it("excuses anything with a statement separator", () => {
    expect(looksLikeCopy("const a = 1; return a")).toBe(false);
  });

  it("refuses a value with no run of two letters", () => {
    expect(looksLikeCopy("1")).toBe(false);
    expect(looksLikeCopy("42%")).toBe(false);
    expect(looksLikeCopy("a")).toBe(false);
  });
});

/**
 * The pair added on 2026-08-28. Each was right about the false positive it
 * fixed; neither was checked against the copy it might excuse, which is the
 * direction that turns this gate off silently.
 */
describe("looksLikeCopy — the two 2026-08-28 exclusions, both directions", () => {
  it("excuses the type union that caused it", () => {
    // `=> void | Promise<void>` leaves this behind five times in one file of
    // server-action props.
    expect(looksLikeCopy("void | Promise")).toBe(false);
  });

  it("excuses the comparison tail that caused it", () => {
    // `photos.length >= maxPhotos ? (` arrives with the `=` as the window's
    // first character.
    expect(looksLikeCopy("= maxPhotos ? (")).toBe(false);
  });

  // Narrowed 2026-09-02 (issue #1258). These two were MEASURED, NOT DESIRED
  // until then: `/\s\|\s/` excused any spaced pipe, so a page title and a badge
  // row went untranslated with a green run. A union's first token is a
  // lowercase primitive and every token is a bare identifier — a title's
  // segments carry spaces, a badge row's first segment is capitalised.
  it("reports a sentence carrying a spaced pipe, while still excusing a type union", () => {
    expect(looksLikeCopy("Book a trip | Blue Mantis Divers")).toBe(true);
    expect(looksLikeCopy("Certified | Nitrox | Rescue")).toBe(true);
    // The construct the rule was added for still passes (pinned above too), and
    // so does the longer union the narrowing had to keep room for.
    expect(looksLikeCopy("string | number | null")).toBe(false);
  });

  // Narrowed the same day, same issue. This was MEASURED, NOT DESIRED:
  // `value.startsWith("=")` excused *every* string beginning with an equals
  // sign. The tail now has to be an operand followed by the `?` the straddled
  // comparison was feeding, which is what a comparison tail always is and a
  // sentence never is.
  it("reports a sentence starting with an equals sign, while still excusing a comparison tail", () => {
    expect(looksLikeCopy("= a sentence a person actually reads")).toBe(true);
    expect(looksLikeCopy("= maxPhotos ? (")).toBe(false);
    // The window can open on a property access as readily as a bare name.
    expect(looksLikeCopy("= trip.maxDivers ? (")).toBe(false);
  });
});

describe("findCopy — JSX", () => {
  it("finds a text node", () => {
    expect(texts("<p>Ready to dive?</p>")).toEqual(["Ready to dive?"]);
  });

  it("finds copy wearing a braced-string disguise", () => {
    expect(texts('<p> {"Ready to dive?"} </p>')).toContain("Ready to dive?");
  });

  it("finds a copy attribute in either quote style", () => {
    expect(texts('<input placeholder="Search divers" />')).toEqual(['placeholder="Search divers"']);
    expect(texts("<img alt='A reef at dawn' />")).toEqual(['alt="A reef at dawn"']);
  });

  it("leaves className, href and test ids alone", () => {
    expect(texts('<a href="/s/blue-mantis" className="text-lg font-semibold">{name}</a>')).toEqual(
      [],
    );
  });

  it("never reads prose out of a comment", () => {
    expect(texts("// Ready to dive? is the heading we removed\nconst a = 1;")).toEqual([]);
    expect(texts("/* Ready to dive? */\nconst a = 1;")).toEqual([]);
  });

  it("reports the original line after a multiline comment", () => {
    const source = "/* first\n * second\n */\n<p>Ready to dive?</p>";
    expect(findCopy(source, { isTsx: true })[0].line).toBe(4);
  });

  it("finds nothing in a .ts file's JSX-shaped text", () => {
    // Only `.tsx` carries JSX; the `.ts` walk is the narrower label-map one.
    expect(texts("<p>Ready to dive?</p>", false)).toEqual([]);
  });
});

describe("findCopy — an English fallback behind || ?? or a ternary", () => {
  /**
   * The shape `SeatDiverPanel` shipped four times (2026-10-11 review, item 31):
   * every window holding `||` or `? :` is excused as an expression, so the
   * fallback inside it was never read. These are its own lines, verbatim.
   */
  const seatDiverPanelBefore = `export function Panel({ copy, query }) {
  return (
    <div>
      <SubmitButton pendingLabel={copy.adding}>
        {copy.confirmMatchesSubmit || "Create new diver anyway"}
      </SubmitButton>
      <PersonSearchForm addDiverLabel={!query ? copy.addDiver || "Add diver" : undefined} />
      <p>
        {copy.addDiverPrompt ? fill(copy.addDiverPrompt, { query }) : "Not listed?"}{" "}
        <Link href={addHref}>{copy.addDiverAction || "Add diver"}</Link>
      </p>
    </div>
  );
}`;

  it("finds all four of SeatDiverPanel's fallbacks", () => {
    expect(texts(seatDiverPanelBefore).sort()).toEqual(
      ["Add diver", "Add diver", "Create new diver anyway", "Not listed?"].sort(),
    );
  });

  it("finds the ?? form and the ternary's first branch, in .ts as well as .tsx", () => {
    expect(texts('const who = session.user.name ?? "A teammate";', false)).toEqual(["A teammate"]);
    expect(texts('const label = solo ? "Just you" : other;', false)).toEqual(["Just you"]);
  });

  it("leaves code-shaped fallbacks alone: locales, tones, class lists, paths", () => {
    expect(texts('const l = shop.defaultLocale ?? "en-US";')).toEqual([]);
    expect(texts('const tone = ok ? "success" : "danger";')).toEqual([]);
    expect(texts('<div className={wide ? "mt-4 text-sm" : "mt-2"} />')).toEqual([]);
    expect(texts('const to = back || "/shop/blue-mantis";')).toEqual([]);
  });

  it("does not read an object literal's value as a ternary branch", () => {
    expect(texts('export const metadata = { title: "Team — DiveDay" };', false)).toEqual([]);
  });

  it("honours an exemption on the line", () => {
    expect(
      texts('const n = named("rider") ?? "Owen Quint"; // i18n-exempt: seeded fixture name', false),
    ).toEqual([]);
  });
});

describe("findCopy — label maps in .ts", () => {
  it("finds a prose-named property", () => {
    expect(texts('const M = { message: "That seat is taken" };', false)).toEqual([
      'message: "That seat is taken"',
    ]);
  });

  it("leaves a class map alone", () => {
    // `variant`/`tone`/`size` keys are deliberately outside copyProperties.
    expect(texts('const M = { variant: "rounded-2xl border border-border" };', false)).toEqual([]);
  });
});

describe("findCopy — exemptions", () => {
  it("honours an exemption on the line", () => {
    expect(texts("<p>Ready to dive?</p> {/* i18n-exempt: brand name */}")).toEqual([]);
  });

  it("honours an exemption on the line above", () => {
    expect(texts("{/* i18n-exempt: brand name */}\n<p>Ready to dive?</p>")).toEqual([]);
  });

  // Narrowed 2026-09-02 (issue #1258). This was MEASURED, NOT DESIRED: the
  // reason check was `\s*\S`, and in the JSX form the comment's own closing
  // `*/` supplied the non-space character, so a reasonless exemption switched
  // the line off. It now demands a letter, which is what every one of the
  // repo's written reasons already starts with.
  it("refuses a reasonless exemption in either comment form", () => {
    expect(texts("{/* i18n-exempt: */}\n<p>Ready to dive?</p>")).toEqual(["Ready to dive?"]);
    expect(texts("// i18n-exempt:\n<p>Ready to dive?</p>")).toEqual(["Ready to dive?"]);
    // A reason still exempts, in both forms.
    expect(texts("{/* i18n-exempt: brand name */}\n<p>Ready to dive?</p>")).toEqual([]);
    expect(texts("// i18n-exempt: brand name\n<p>Ready to dive?</p>")).toEqual([]);
  });

  it("refuses a reasonless whole-file exemption too", () => {
    // `EXEMPT_FILE` carried the identical hole and is narrowed with it: a
    // file-wide switch is the more dangerous of the two to leave unexplained.
    expect(EXEMPT_FILE.test("{/* i18n-exempt-file: */}")).toBe(false);
    expect(EXEMPT_FILE.test("{/* i18n-exempt-file: template copy */}")).toBe(true);
  });

  it("refuses an exemption that is not in a comment", () => {
    // An escape hatch a plain string can trigger is a hole, not a hatch.
    expect(EXEMPT_FILE.test("<p>Write i18n-exempt-file: reason to skip</p>")).toBe(false);
    expect(EXEMPT_FILE.test("// i18n-exempt-file: generated template copy")).toBe(true);
  });
});

describe("findCopy — code the >…< window opens on, with no exemption", () => {
  it("reads an action prop's `=> void | Promise<void>` type as code, beside a sentence it still reports", () => {
    const source = [
      "type Props = {",
      "  action: (formData: FormData) => void | Promise<void>;",
      "  onAdd: (formData: FormData) => void | Promise<void>;",
      "};",
      "export function Form({ action }: Props) {",
      "  return <form action={action}><button>Save changes</button></form>;",
      "}",
    ].join("\n");
    expect(texts(source)).toEqual(["Save changes"]);
  });

  it("reads a multi-line parameter type as code", () => {
    const source = [
      "export async function resolve(",
      "  db: Awaited<ReturnType<typeof getDb>>,",
      "  shopId: string,",
      ") {}",
    ].join("\n");
    expect(texts(source, false)).toEqual([]);
  });

  it("reads an arrow body as code, while text after a real tag is still a text node", () => {
    const source = [
      "{sizes.map((size) =>",
      "  size.requires.some((name) => asked[name]) ? (",
      "    <Field key={size.name} label={size.label}>Pick a size</Field>",
      "  ) : null,",
      ")}",
    ].join("\n");
    expect(texts(source)).toEqual(["Pick a size"]);
    expect(texts("{items.map((item) => <li>Ready to dive?</li>)}")).toEqual(["Ready to dive?"]);
  });
});

describe("SCANS — which files the walks read", () => {
  const scanOf = (file) =>
    SCANS.find(
      (scan) =>
        scan.roots.some((root) => file.startsWith(`${root}/`)) && scan.include(path.basename(file)),
    );
  const labelMap = 'export const ROWS = [{ label: "Wall dive on the north reef" }];';

  it("leaves shop-editable starter content and test files unread", () => {
    expect(scanOf("src/content/dive-sites/honduras-guanaja.ts")).toBeUndefined();
    expect(scanOf("src/content/course-templates-es/part-a1.ts")).toBeUndefined();
    expect(
      scanOf("src/app/shop/[shopSlug]/trips/[id]/_components/BulkOffer.test.tsx"),
    ).toBeUndefined();
    expect(scanOf("src/test/shop-facts/empty-the-board.ts")).toBeUndefined();
  });

  it("still refuses the same words in the app, components and the domain", () => {
    for (const file of [
      "src/app/shop/[shopSlug]/trips/[id]/_components/BulkOffer.tsx",
      "src/components/RowMenu.tsx",
      "src/lib/sites/dive-site-labels.ts",
    ]) {
      const scan = scanOf(file);
      expect(scan, file).toBeDefined();
      expect(scan.find(labelMap, file), file).toHaveLength(1);
    }
  });
});
