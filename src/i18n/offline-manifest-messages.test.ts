import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { stripComments } from "@/test/source";
import { offlineManifestTranslator } from "./offline-manifest-messages";
import { staffSoulsOnBoardLine } from "./staff-participant-labels";

/**
 * **What the offline boat manifest is allowed to cost a diver at the rail**.
 *
 * `OfflineManifestView` is a Client Component, so every namespace its module
 * graph reaches is downloaded by whoever opens the manifest — on a phone, from
 * cache, possibly with no signal. It used to import `staffTranslator`, which
 * pulls both locale barrels: 31 namespaces times two locales for the two it reads.
 *
 * **These tests are the whole guard, not a belt beside a braces.** A direct
 * `t("gear.title")` in the view is a compile error, but next-intl's translator
 * is method-declared and therefore bivariant, so passing the narrow translator
 * to a helper typed `StaffTranslator` compiles silently. The compiler will not
 * stop a helper reaching a third namespace, and after this change that is no
 * longer harmless: the key does not resolve, and a roll-call row would render a
 * raw `shared.readiness.status.blocked` beside a diver's name.
 *
 * That is still the right trade — an unmistakably broken string is safer on a
 * roll call than a plausible wrong word, and the alternative was handing a
 * Spanish crew silent English — but it means everything below has to actually
 * bite. Each case says what it would catch.
 */

const ROOT = process.cwd();
const VIEW = "src/features/boarding/offline-manifest/OfflineManifestView.tsx";
/** The view's sections, split out of it, and every bit as much in the client graph. */
const VIEW_SECTIONS = "src/features/boarding/offline-manifest";

/** The view and each of its section modules — the files that render words. */
function viewFiles(): string[] {
  const sections = readdirSync(path.join(ROOT, VIEW_SECTIONS))
    .filter((file) => /\.tsx?$/.test(file) && !file.includes(".test."))
    .map((file) => `${VIEW_SECTIONS}/${file}`);
  return [VIEW, ...sections];
}

/**
 * The two the narrow module ships. Was three until issue #1359 moved the
 * emergency card's six keys into `manifest.json` and dropped `trips` — 613
 * lines carried for 301 bytes of copy.
 */
const SHIPPED = ["manifest", "shared"] as const;

/** The 31 staff namespaces, off disk — one JSON file each. */
function staffNamespaces(): string[] {
  return readdirSync(path.join(ROOT, "src/i18n/locales/en-US/staff"))
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.replace(/\.json$/, ""));
}

/**
 * Every module whose staff keys the view can reach: the view, plus each
 * `@/i18n/*` module it imports that exists as a source file.
 *
 * **Derived rather than listed**, because listing it only derives half the
 * question. The namespaces were already read off disk; the *reachability* was
 * five hand-written paths, so a later `import { buddyTeamLabelText } from
 * "@/i18n/buddy-labels"` — a `StaffTranslator`-typed helper sitting one
 * directory away — would have put a raw dotted key on a boat manifest with this
 * suite green.
 *
 * Scanning a whole helper module over-approximates: the view calls five
 * functions out of those files, not all of them. That is the safe direction
 * here, and a false alarm costs a reader one look.
 */
function reachableModules(): string[] {
  const view = viewFiles()
    .map((file) => readFileSync(path.join(ROOT, file), "utf8"))
    .join("\n");
  const imported = [...view.matchAll(/from "@\/i18n\/([a-z-]+)"/g)]
    .map((match) => `src/i18n/${match[1]}.ts`)
    .filter((file) => {
      try {
        readFileSync(path.join(ROOT, file));
        return true;
      } catch {
        return false;
      }
    });
  return [...viewFiles(), ...new Set(imported)];
}

/**
 * Staff namespaces a file mentions, as `"<namespace>.<something>"` or
 * `` `<namespace>.${…}` ``.
 *
 * Backticks count: the view builds two keys by interpolation, and both are
 * `shared.*` today. A future `` t(`gear.${kind}`) `` would otherwise pass this
 * scan and ship a dotted key.
 *
 * Matched against the real namespace list rather than by shape, because these
 * files also hold **diver** bundle keys — `trip.`, `course.`, `common.`,
 * `ready.` — for the sibling functions that take a `DiverTranslator`. Those are
 * a different bundle and none of this view's business. `trips` is a staff
 * namespace and `trip` is not, which is exactly the distinction a
 * shape-matching regex would get wrong.
 *
 * **Comments are stripped first, and that is not tidiness.** This scan read the
 * whole file, so a docblock naming a database column in backticks — the view
 * carried two saying `` `bookings.status` `` — matched as a message key and
 * failed the first assertion below, because `bookings` is also a staff
 * namespace. It cost a red CI shard on 2026-09-12 and was then made to pass by
 * rewording the prose, which hid the cause rather than removing it. `orders`,
 * `divers`, `gear` and `trips` are all table names too, so the next one was a
 * matter of time. The docblock above calls a false alarm here worth "one look";
 * an alarm a reader answers by editing a comment is worth less than that.
 */
function staffNamespacesIn(file: string, known: readonly string[]): string[] {
  const source = stripComments(readFileSync(path.join(ROOT, file), "utf8"));
  const found = [...source.matchAll(/["`]([a-zA-Z]+)\.[a-zA-Z$][\w.${}]*["`]/g)]
    .map((match) => match[1] as string)
    .filter((namespace) => known.includes(namespace));
  return [...new Set(found)].sort();
}

describe("the offline manifest's message bundle", () => {
  it("resolves the real passenger split and overlapping-role copy through the narrow bundle", () => {
    for (const locale of ["en-US", "es-ES"]) {
      const t = offlineManifestTranslator(locale);
      const line = staffSoulsOnBoardLine(
        t,
        { totalDivers: 6, byType: { diver: 3, snorkeler: 2, rider: 1 } },
        2,
        7,
      );
      expect(line).toContain("7");
      expect(line).not.toContain("manifest.");
      expect(line).not.toContain("participants.");
    }
  });

  it("ships every staff namespace the view and its helpers can reach", () => {
    const known = staffNamespaces();
    expect(known.length, "expected the staff bundle to have namespaces").toBeGreaterThan(20);

    const modules = reachableModules();
    expect(modules.length, "the import scan found no @/i18n modules").toBeGreaterThan(1);

    const reached = [...new Set(modules.flatMap((file) => staffNamespacesIn(file, known)))].sort();
    expect(reached.length, "found no staff keys at all — the scan is broken").toBeGreaterThan(0);

    const unshipped = reached.filter((namespace) => !SHIPPED.includes(namespace as never));
    expect(
      unshipped,
      `these namespaces are reachable from the offline manifest but not shipped by ` +
        `offline-manifest-messages.ts, so they would render as raw dotted keys: ${unshipped.join(", ")}`,
    ).toEqual([]);
  });

  /**
   * The other direction, and the one that keeps the saving. A namespace shipped
   * but unreached is bytes on a phone at the rail for nothing.
   */
  it("ships nothing the view and its helpers do not reach", () => {
    const known = staffNamespaces();
    const reached = new Set(reachableModules().flatMap((file) => staffNamespacesIn(file, known)));
    expect([...SHIPPED].filter((namespace) => !reached.has(namespace))).toEqual([]);
  });

  /**
   * **A namespace named in a comment is prose, not a key**, and the scan has to
   * know the difference. `bookings.status` is a database column this view's
   * docblocks have every reason to name; it is also, as a string, exactly what
   * a `t("bookings.…")` call looks like. Both directions are asserted, because
   * stripping comments is only safe if it cannot also strip a key.
   */
  it("reads keys and not prose", () => {
    const known = staffNamespaces();
    expect(known).toContain("bookings");
    const viewKeys = new Set(viewFiles().flatMap((file) => staffNamespacesIn(file, known)));
    expect([...viewKeys].sort()).toEqual(["manifest", "shared"]);

    const withComments = stripComments(
      [
        "/** the copy decides what `bookings.status` was when the copy was taken */",
        "// `orders.title` in a line comment is prose too",
        'const key = "gear.title";',
        'const url = "https://example.test/x";',
      ].join("\n"),
    );
    expect(withComments).toContain('"gear.title"');
    expect(withComments).toContain("https://example.test/x");
    expect(withComments).not.toContain("bookings.status");
    expect(withComments).not.toContain("orders.title");
  });

  /**
   * **The actual regression path**, and the one nothing else here covers.
   *
   * The narrow module's messages come from its own four JSON imports, so nothing
   * the view imports can change them — which means re-adding
   * `import { staffTranslator } from "@/i18n/staff-messages"` to the view
   * brings 107 KB back with every other test in this file still green. The
   * bytes are absent because the import is, so the import is what to assert.
   */
  it("keeps the full staff bundle out of the client graph", () => {
    for (const file of viewFiles()) {
      const view = readFileSync(path.join(ROOT, file), "utf8");
      expect(view, file).not.toContain('from "@/i18n/staff-messages"');
    }
    const module = readFileSync(path.join(ROOT, "src/i18n/offline-manifest-messages.ts"), "utf8");
    expect(module).not.toContain("./staff-messages");
    const fallback = readFileSync(path.join(ROOT, "src/i18n/message-fallback.ts"), "utf8");
    expect(module).toContain('from "./message-fallback"');
    expect(fallback).not.toMatch(/^\s*import\s/m);
    expect([...module.matchAll(/from "\.\/locales\/[^"]+"/g)]).toHaveLength(6);
  });

  it("resolves a key from each of the two, in both locales", () => {
    for (const locale of ["en-US", "es-ES"]) {
      const t = offlineManifestTranslator(locale);
      // Real keys this surface renders, one per namespace. The emergency card
      // — the chamber, the dive-accident hotline, the shore contact and the
      // plan — is the single block on this page most worth resolving in the
      // reader's own language, and it moved into `manifest` with issue #1359.
      expect(t("shared.readiness.status.ready")).not.toContain("shared.");
      expect(t("manifest.diverFactsSummary")).not.toContain("manifest.");
      expect(t("manifest.emergency.heading")).not.toContain("manifest.");
    }
  });

  /**
   * **The bundle is narrow at runtime, not just at build time.** `gear.title`
   * is a real key in a real staff namespace this module does not ship, so
   * resolving it must fail. It throws rather than falling back because
   * `translatorOnError` rethrows outside production by design.
   *
   * The key has to exist for this to prove anything: an earlier version probed
   * `gear.heading`, which is in no namespace at all, so it threw whether or not
   * `gear` was shipped and asserted nothing.
   */
  it("cannot resolve a namespace it does not ship", () => {
    const t = offlineManifestTranslator("en-US");
    expect(t("shared.readiness.status.ready")).toBeTruthy();
    expect(() => t("gear.title" as never)).toThrow(/MISSING_MESSAGE/);
  });
});
