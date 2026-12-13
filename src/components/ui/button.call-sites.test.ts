import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { type ButtonSize, buttonClass } from "./button";

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("buttonClass", () => {
  /**
   * The colour half of the same trap, policed across the tree rather than in
   * one assertion — because the failure is *silent*. Thirty-one call sites had
   * written `className: "text-foreground"` against the `secondary` variant's
   * own `text-primary`, and every one of them rendered primary: two utilities
   * for one property resolve by stylesheet order, and Tailwind v4 emits colour
   * utilities alphabetically by token name, so `.text-primary` lands after both
   * `.text-foreground` and `.text-muted`. Nothing errors, nothing looks broken,
   * and the class string reads as though someone already fixed it.
   *
   * `check-styles.mjs` polices raw hex the same way; this is the equivalent for
   * "a colour a button will never wear". The answer to a button that needs a
   * label colour no variant offers is a **new variant**, the same answer
   * `flush` gave for padding — never Tailwind's `!` suffix, which papers over
   * one instance and leaves the next override just as inert.
   */
  describe("no call site passes a color through className", () => {
    /**
     * Every `text-<token>` that names a colour, read off the `@theme` block in
     * `globals.css` rather than hard-coded here — so a token added tomorrow is
     * covered without anyone remembering this file. Sizes (`text-sm`),
     * alignment (`text-center`) and wrapping (`text-balance`) are not in that
     * block and are therefore not matched.
     */
    const colourTokens = (prefix = "text") => {
      const css = readFileSync(join(SRC_DIR, "app", "globals.css"), "utf8");
      const theme = css.slice(css.indexOf("@theme inline"));
      return new Set(
        [...theme.matchAll(/--color-([a-z0-9-]+):/g)].map((match) => `${prefix}-${match[1]}`),
      );
    };

    const sourceFiles = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) return sourceFiles(full);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
      });

    /**
     * The text of every `buttonClass(...)` argument list in a file, found by
     * balancing parentheses rather than by a regex — the argument may be a
     * ternary, a spread, or a nested call, and a regex that stops at the first
     * `)` reads none of those.
     */
    function buttonClassArgs(source: string): string[] {
      const found: string[] = [];
      const call = "buttonClass(";
      for (let at = source.indexOf(call); at !== -1; at = source.indexOf(call, at + 1)) {
        let cursor = at + call.length;
        let depth = 1;
        while (cursor < source.length && depth > 0) {
          if (source[cursor] === "(") depth += 1;
          else if (source[cursor] === ")") depth -= 1;
          cursor += 1;
        }
        found.push(source.slice(at + call.length, cursor - 1));
      }
      return found;
    }

    it("hands no `text-<color>` token to buttonClass", () => {
      const colours = colourTokens();
      expect(colours.size, "globals.css @theme colors were not found").toBeGreaterThan(5);

      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of args.match(/text-[a-z0-9-]+/g) ?? []) {
            if (colours.has(token)) offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }

      // Listed, not counted: the message has to name the file, because the
      // whole point is that nothing on screen will.
      expect(offenders).toEqual([]);
    });

    it("hands no border or fill color to buttonClass: the box is the variant's", () => {
      // Eight public call sites wrote `border-border-strong` over `secondary`'s
      // own `border-border` while the marketing header's did not, so the
      // header's "Try the demo" and the hero's "Get set up" were one button
      // drawn with two borders on the same screen (#e3e3e8 against #86868b,
      // K-38). A border a page needs is a variant (`outline`), decided once.
      const colours = new Set([...colourTokens("border"), ...colourTokens("bg")]);
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of args.match(/(?<![\w-])(?:[\w-]+:)*(?:border|bg)-[a-z0-9-]+/g) ?? []) {
            if (colours.has(token.replace(/^(?:[\w-]+:)+/, ""))) {
              offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
            }
          }
        }
      }
      expect(offenders).toEqual([]);
    });

    it("hands no font weight to buttonClass: the weight is the size's", () => {
      // The marketing header's CTA passed `font-semibold` over `md`'s
      // `font-medium` and rendered at 600 beside the hero's 500 (K-38). Two
      // weights resolve by stylesheet order, so this one won by luck, and a
      // size is the one place a button's type is decided.
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of args.match(
            /(?<![\w-])(?:[\w-]+:)*font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)(?![\w-])/g,
          ) ?? []) {
            offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });

    it("hands no vertical padding or type size to buttonClass: the height and the label are the size's", () => {
      // The public trip's two submits passed `px-6 py-3 text-base` over `md`'s
      // `px-4 py-2.5 text-base`: `py-3` won only because Tailwind emits it
      // after `py-2.5`, `text-base` said again what `md` says, and the pair
      // drew the page's one 48px primary as a second signature beside every
      // other (K-481). A button's height and label size are a rung of
      // `sizes`, decided once; a new one is a size, not a call site's string.
      // The horizontal half is `flush`'s: `px-*` has its own sweep.
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of [
            ...(args.match(/(?<![\w-])(?:[\w-]+:)*p[ytb]?-[\w.[\]]+/g) ?? []),
            ...(args.match(/(?<![\w-])(?:[\w-]+:)*text-(?:xs|sm|base|lg|[2-9]?xl)(?![\w-])/g) ??
              []),
          ]) {
            offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });

    it("hands no font size to buttonClass: the type, and the line it sets, are the size's", () => {
      // A counter surface once passed `text-[1.25rem]` over `boat`'s
      // `text-base`. The arbitrary size won the font, and `text-base`'s
      // unitless 1.5 line-height scaled with it: 14 + 30 + 14 made a 58px
      // `boat` where every other one is 56 (K-339). A label size a surface
      // needs is a size here, with its own leading, decided once.
      //
      // A repeat of the size's own token fights nothing and is not counted
      // here; the sweep above refuses it as noise (K-481).
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          const size = (args.match(/\bsize:\s*"([\w-]+)"/)?.[1] ?? "md") as ButtonSize;
          const own = new Set(buttonClass({ size }).split(/\s+/));
          for (const token of args.match(
            /(?<![\w-])(?:[\w-]+:)*text-(?:xs|sm|base|lg|\d?xl|\[[^\]\s]+\])(?:\/[\w.[\]]+)?(?![\w-])/g,
          ) ?? []) {
            if (!own.has(token)) offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });

    it("hands no negative inline margin to buttonClass: the sideways outdent is `flush`", () => {
      // A ghost's invisible padding put its label 12px inside the column it
      // started or ended — seasons' Delete at x 478 against the fields' 466 —
      // and the answer at call sites was a hand cancel (`-ml-3`, `-mr-4`,
      // `-ms-2`), which only ever cancelled one side, clipped rings in
      // `overflow-hidden` cards, and left the next site to find its own
      // number (pixel probe, K-06). `flush` is the one sideways outdent: it knows the
      // size's padding and keeps 8px of room for a hover fill.
      //
      // This reads what is written in the call. A class that reaches
      // `buttonClass` through a prop is outside it — the week board's
      // `RowActions` takes `-me-2` that way, on an `icon-sm` square, which has
      // no label to line up and which `flush` leaves alone.
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of args.match(/(?<![\w-])(?:[\w-]+:)*-m[xlrse]-[\w.[\]]+/g) ?? []) {
            offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });

    it("hands no zero inline padding to buttonClass: dropping the size's padding is `flush`", () => {
      // `className: "px-0"` reads as though someone lined the words up, and
      // does nothing: Tailwind emits `px-0` before the size's `px-3`, so the
      // size wins by stylesheet order. The storefront's "See After dark
      // departures" rendered 12px inside the season note above it that way,
      // and the builder's "Start blank" and a form draft's "Start over" sat
      // 12px further from their status line than they asked (pixel-craft
      // K-194). `flush` is the spelling that works.
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of args.match(/(?<![\w-])(?:[\w-]+:)*p[xse]-0(?![\w.[\]])/g) ?? []) {
            offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });

    /**
     * Every element whose own `className` literal pulls it sideways with a
     * negative inline margin and which wraps a quiet button — the hand cancel
     * of the test above, one level up. A margin the same element hands back as
     * padding (`-mx-2 px-2`, a fill's room) moves no word and is not one.
     *
     * Read by indentation, which Biome keeps honest: an element runs from its
     * opening `<tag` to the first `</tag>` at the same indent. A quiet button
     * is a `buttonClass({ variant: "ghost" | "danger-ghost" … })` written
     * inside it; one drawn by a component (`Copyable`) is not seen.
     */
    function bleedingWrappers(source: string): string[] {
      const lines = source.split("\n");
      const found: string[] = [];
      const negativeInline = /(?<![\w-])((?:[\w-]+:)*)-m([xlrse])-([\w.[\]]+)/g;
      for (const [at, line] of lines.entries()) {
        for (const literal of line.match(/className=(?:"[^"]*"|\{`[^`]*`\})/g) ?? []) {
          const classes = literal.split(/[\s"`{}=]+/);
          for (const [token, prefix, side, size] of literal.matchAll(negativeInline)) {
            if (classes.includes(`${prefix}p${side}-${size}`)) continue;
            let open = at;
            while (open >= 0 && !/^\s*<[A-Za-z]/.test(lines[open])) open -= 1;
            const [, indent, tag] = lines[open]?.match(/^(\s*)<([\w.]+)/) ?? [];
            if (!tag) continue;
            let end = at;
            while (end < lines.length && !/[^=]>\s*$|^\s*>\s*$/.test(lines[end])) end += 1;
            if (/\/>\s*$/.test(lines[end] ?? "")) continue;
            const close = lines.findIndex((l, i) => i > end && l.startsWith(`${indent}</${tag}>`));
            if (close < 0) continue;
            const body = lines.slice(open, close).join("\n");
            if (/buttonClass\(\{[^}]*variant: "(?:danger-)?ghost"/.test(body)) {
              found.push(`${token} on line ${at + 1}`);
            }
          }
        }
      }
      return found;
    }

    it("bleeds no wrapper of a quiet button sideways: the row's first control goes `flush`", () => {
      // The roster's foot row was `-mx-3` around a link and a danger-ghost, so
      // the pair sat on the text column and the first control stood 4px from
      // the card's clip, where its ring needed drawing inside (K-06). The
      // shape as it was, so the sweep is known to see it:
      const roster = [
        '        <div className="mt-4 border-t border-border pt-4">',
        '          <div className="-mx-3 flex flex-wrap items-center gap-x-1 gap-y-2">',
        "            <form action={removeBookingAction}>",
        "              <InlineConfirm",
        "                triggerClassName={buttonClass({",
        '                  variant: "danger-ghost",',
        '                  size: "sm",',
        "                })}",
        "              />",
        "            </form>",
        "          </div>",
        "        </div>",
      ].join("\n");
      expect(bleedingWrappers(roster)).toEqual(["-mx-3 on line 2"]);
      // A fill's room is handed straight back and moves nothing.
      expect(bleedingWrappers(roster.replace("-mx-3 ", "-mx-2 px-2 "))).toEqual([]);

      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const hit of bleedingWrappers(source)) {
          offenders.push(`${relative(SRC_DIR, file)}: ${hit}`);
        }
      }
      expect(offenders).toEqual([]);
    });

    it("hands no 44px or 48px square to buttonClass: a glyph with no label is `icon-sm` or `icon`", () => {
      // The public schedule's month arrows were `sm` with `min-w-11` passed
      // by hand, the square `icon-sm` exists for, and a `text-base` beside it
      // that did nothing: `.text-sm` is emitted after `.text-base`, so the
      // size's won (K-41). A square spelled at a call site is the four-way
      // drift `icon` was written to end. (A labelled chip's floor is not a
      // square: the weekday pills' `min-w-12` keeps "M" from a sliver.)
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of args.match(
            /(?<![\w-])(?:[\w-]+:)*(?:(?:w|size)-1[12]|min-w-11)(?![\w.-])/g,
          ) ?? []) {
            offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });

    it("hands no radius to buttonClass: the corner is `shape`'s", () => {
      // Two radius utilities resolve by stylesheet order, and `.rounded-full`
      // is emitted before `.rounded-lg`, so a pill asked for through
      // `className` drew the rung's 12px corners (K-44).
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of args.match(/(?<![\w-])(?:[\w-]+:)*rounded(?:-[\w[\]/.-]+)?/g) ?? []) {
            offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });

    it("hands no bare `hover:` to buttonClass, which would paint on a disabled button", () => {
      // The variants guard their hovers against a disabled control; a caller's own
      // `hover:` would not be, and would bring back the fill on a disabled
      // control that K-137 took away.
      const offenders: string[] = [];
      for (const file of sourceFiles(SRC_DIR)) {
        const source = readFileSync(file, "utf8");
        if (!source.includes("buttonClass(")) continue;
        for (const args of buttonClassArgs(source)) {
          for (const token of args.match(/(?<![\w:-])hover:[^\s"'`]+/g) ?? []) {
            offenders.push(`${relative(SRC_DIR, file)}: ${token}`);
          }
        }
      }
      expect(offenders).toEqual([]);
    });
  });
});
