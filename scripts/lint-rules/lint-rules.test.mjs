import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

/**
 * The Biome rules in this folder, run through the repository's real `biome.json` on fixture
 * files, so each case exercises the rule *and* the override that scopes it. They replaced
 * `check:repo` guards (check-clock, check-intl-cache, check-timezone, check-redirect-in-try,
 * check-soft-delete, check-sentry-imports, check-seat-status, check-open-graph, check-redirect-slugs,
 * and, with the types in src/lib/platform/env.ts, check-env-reads and check-harness-env); the cases below are those guards' cases, and the "leaves alone"
 * ones carry as much weight as the refusals.
 */

describe("clock", () => {
  const wallClock = "export const a = new Date();\nexport const b = Date.now();\n";

  it.each(["src/lib/x.ts", "src/db/x.ts", "src/features/f/x.tsx"])(
    "refuses a bare wall-clock read in %s",
    (file) => {
      expect(refusals({ [file]: wallClock }, "clock")).toEqual([`${file}:1`, `${file}:2`]);
    },
  );

  it("refuses one in a test under a guarded root — real time running ahead of the freeze", () => {
    expect(refusals({ "src/db/x.test.ts": wallClock }, "clock")).toEqual([
      "src/db/x.test.ts:1",
      "src/db/x.test.ts:2",
    ]);
  });

  it("leaves a parameterised parse alone", () => {
    expect(refusals({ "src/lib/x.ts": "export const a = new Date(startsAt);\n" }, "clock")).toEqual(
      [],
    );
  });

  it("leaves the clock module and its own test alone", () => {
    expect(
      refusals(
        { "src/lib/time/clock.ts": wallClock, "src/lib/time/clock.test.ts": wallClock },
        "clock",
      ),
    ).toEqual([]);
  });

  it("leaves src/app alone, where client components read the browser clock", () => {
    expect(refusals({ "src/app/x.tsx": wallClock }, "clock")).toEqual([]);
  });

  it("leaves the words in a comment or a string alone", () => {
    expect(
      refusals(
        { "src/lib/x.ts": '// not `new Date()`\nexport const s = "Date.now()";\n' },
        "clock",
      ),
    ).toEqual([]);
  });
});

describe("intlCache", () => {
  it.each([
    ["a constructor", 'export const f = new Intl.NumberFormat("en");\n'],
    ["a list formatter", 'export const f = new Intl.ListFormat("en", { type: "and" });\n'],
    ["a toLocale* call", 'export const s = d.toLocaleDateString("en", { timeZone: z });\n'],
    ["an optional-chained one", "export const s = d?.toLocaleString();\n"],
  ])("refuses %s", (_name, source) => {
    expect(refusals({ "src/components/x.tsx": source }, "intlCache")).toEqual([
      "src/components/x.tsx:1",
    ]);
  });

  it.each(["src/app", "src/components", "src/lib", "src/db", "src/features", "src/i18n"])(
    "covers %s",
    (root) => {
      const file = `${root}/x.ts`;
      expect(
        refusals({ [file]: 'export const f = new Intl.PluralRules("en");\n' }, "intlCache"),
      ).toEqual([`${file}:1`]);
    },
  );

  it("leaves Intl.Locale alone — a parsed value, nothing to compile", () => {
    expect(
      refusals({ "src/lib/x.ts": 'export const l = new Intl.Locale("es-ES");\n' }, "intlCache"),
    ).toEqual([]);
  });

  it("leaves case folding alone", () => {
    expect(
      refusals({ "src/lib/x.ts": 'export const s = name.toLocaleLowerCase("es");\n' }, "intlCache"),
    ).toEqual([]);
  });

  it("leaves the cache itself, tests, and code outside the roots alone", () => {
    const source = 'export const f = new Intl.NumberFormat("en");\n';
    expect(
      refusals(
        {
          "src/lib/time/intl-cache.ts": source,
          "src/lib/time/format.test.ts": source,
          "src/test/x.ts": source,
          "scripts/x.mjs": source,
        },
        "intlCache",
      ),
    ).toEqual([]);
  });
});

describe("timezone", () => {
  it.each([
    ["a formatter with no options", 'export const f = new Intl.DateTimeFormat("en");\n'],
    [
      "a formatter whose options name no zone",
      'export const f = new Intl.DateTimeFormat("en", { hour: "numeric" });\n',
    ],
    ["a bare toLocaleString", "export const s = d.toLocaleString();\n"],
    ["an optional-chained toLocaleTimeString", 'export const s = d?.toLocaleTimeString("en");\n'],
    [
      "timeZoneName, which names how to print a zone, not which one",
      'export const f = new Intl.DateTimeFormat("en", { timeZoneName: "short" });\n',
    ],
  ])("refuses %s", (_name, source) => {
    expect(refusals({ "src/app/x.tsx": source }, "timezone")).toEqual(["src/app/x.tsx:1"]);
  });

  it.each([
    ["shorthand", 'new Intl.DateTimeFormat("en", { timeZone });'],
    ["a deliberate UTC", 'new Intl.DateTimeFormat("en", { timeZone: "UTC" });'],
    ["a zone read off a value", 'd.toLocaleString("en", { tz: shop.timeZone });'],
    ["a spread beside it", 'd.toLocaleDateString("en", { ...base, timeZone: z });'],
    [
      "options spanning lines and nesting",
      'd.toLocaleString("en", {\n  hour: cond ? "numeric" : "2-digit",\n  timeZone: z,\n});',
    ],
  ])("leaves %s alone", (_name, statement) => {
    expect(refusals({ "src/lib/x.ts": `export const v = ${statement}\n` }, "timezone")).toEqual([]);
  });

  it("leaves tests and src/i18n alone", () => {
    const source = "export const s = d.toLocaleString();\n";
    expect(refusals({ "src/lib/x.test.ts": source, "src/i18n/x.ts": source }, "timezone")).toEqual(
      [],
    );
  });
});

describe("redirectInTry: the bug", () => {
  const lines = (source, file = "src/app/x.ts") => refusals({ [file]: source }, "redirectInTry");

  it("catches a redirect written in a try body", () => {
    expect(lines("try {\n  redirect('/sign-in');\n} catch (e) {\n  log(e);\n}\n")).toEqual([
      "src/app/x.ts:2",
    ]);
  });

  it("catches the gate helpers, whose throw happens a frame down", () => {
    expect(
      lines(
        "async function f() {\n  try {\n    const { shop } = await requireShopSurface(slug);\n  } catch {\n    return null;\n  }\n  try {\n    await requireStaffSession();\n  } catch {}\n}\n",
      ),
    ).toEqual(["src/app/x.ts:3", "src/app/x.ts:8"]);
  });

  it("catches every unwinding call in one try, not only the first", () => {
    expect(lines("try {\n  if (!shop) notFound();\n  forbidden();\n} catch {}\n")).toEqual([
      "src/app/x.ts:2",
      "src/app/x.ts:3",
    ]);
  });

  it("catches one under a try/finally", () => {
    expect(lines("try {\n  unauthorized();\n} finally {\n  done();\n}\n")).toEqual([
      "src/app/x.ts:2",
    ]);
  });

  it("reaches into a callback nested in the try body — it still runs inside it", () => {
    expect(
      lines(
        "async function f() {\n  try {\n    await db.transaction(async (tx) => {\n      notFound();\n    });\n  } catch {}\n}\n",
      ),
    ).toEqual(["src/app/x.ts:4"]);
  });

  it("finds a local helper the file itself declares as never-returning", () => {
    expect(
      lines(
        'function done(path: string, notice: string): never {\n  revalidateAndRedirect(path, notice);\n}\nasync function page() {\n  try {\n    done(p, "invalid");\n  } catch {}\n}\n',
      ),
    ).toEqual(["src/app/x.ts:6"]);
  });

  it("finds one written as an arrow, one returning Promise<never>, and one declared with let", () => {
    expect(
      lines(
        "const refuse = (a: string): never => {\n  redirect(a);\n};\nasync function land(x: string): Promise<never> {\n  redirect(x);\n}\nlet late = async function (x: string): Promise<never> {\n  redirect(x);\n};\nasync function f() {\n  try {\n    refuse('1');\n    await land('1');\n    await late('1');\n  } catch {}\n}\n",
      ),
    ).toEqual(["src/app/x.ts:12", "src/app/x.ts:13", "src/app/x.ts:14"]);
  });

  it("catches a .catch() chained straight onto the gate", () => {
    expect(
      lines("const s = await requireShopSurface(slug, { allow: g }).catch(() => null);\n"),
    ).toEqual(["src/app/x.ts:1"]);
  });

  it("refuses a file it cannot parse rather than calling it clean", () => {
    const { status, diagnostics } = lintFixtures({ "src/app/x.ts": "try {\n  redirect('/x');\n" });
    expect(status).not.toBe(0);
    expect(diagnostics.some((diagnostic) => diagnostic.category === "parse")).toBe(true);
  });
});

describe("redirectInTry: the shapes that are correct", () => {
  const lines = (source, file = "src/app/x.ts") => refusals({ [file]: source }, "redirectInTry");

  it("leaves .then() alone — it does not swallow a throw", () => {
    expect(lines("await requireStaffSession().then((s) => s.user);\n")).toEqual([]);
  });

  it("allows a redirect in the catch — a refusal decided by the failure", () => {
    expect(
      lines("try {\n  await signIn();\n} catch (e) {\n  redirect('/sign-in?error=1');\n}\n"),
    ).toEqual([]);
  });

  it("allows a redirect after the try/catch has finished", () => {
    expect(lines("try {\n  await save();\n} catch {\n  log();\n}\nredirect('/done');\n")).toEqual(
      [],
    );
  });

  it("allows a redirect in a sibling function that merely follows a try", () => {
    expect(
      lines(
        "function a() {\n  try {\n    read();\n  } catch {}\n}\nfunction b() {\n  redirect('/x');\n}\n",
      ),
    ).toEqual([]);
  });

  it("ignores a property or method that merely shares the name", () => {
    expect(
      lines(
        "try {\n  await fetch(url, { redirect: 'manual' });\n  router.redirect('/x');\n} catch {}\n",
      ),
    ).toEqual([]);
  });

  it("ignores a redirect named in a comment or a string inside a try", () => {
    expect(
      lines(
        "try {\n  // redirect('/x') is what the catch does\n  /* notFound() */\n  log(\"redirect(/x)\");\n} catch {}\n",
      ),
    ).toEqual([]);
  });

  it("leaves a test alone — asserting a helper throws means catching the sentinel", () => {
    expect(
      lines("try {\n  redirect('/x');\n} catch {}\n", "src/features/accounts/session.test.ts"),
    ).toEqual([]);
  });

  it("honours a biome-ignore with its reason on the offending line", () => {
    expect(
      lines(
        "try {\n  // biome-ignore lint/plugin/redirectInTry: re-thrown below\n  redirect('/x');\n} catch (e) {\n  throw e;\n}\n",
      ),
    ).toEqual([]);
  });

  it("refuses a hatch with no reason on it — the reason is the whole point", () => {
    const { status, diagnostics } = lintFixtures({
      "src/app/x.ts":
        "try {\n  // biome-ignore lint/plugin/redirectInTry\n  redirect('/x');\n} catch {}\n",
    });
    expect(status).not.toBe(0);
    expect(diagnostics.map((diagnostic) => diagnostic.line)).toContain(3);
  });
});

/**
 * softDelete reads the message bundles, so its fixtures are JSON: one key per line, and a
 * refusal is reported as the key path on that line. Every case is one the deleted
 * check-soft-delete guard carried.
 */
describe("softDelete", () => {
  const bundle = (locale, entries) => {
    const file = `src/i18n/locales/${locale}/x.json`;
    const text = `{\n${entries.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n")}\n}\n`;
    return refusals({ [file]: text }, "softDelete").map(
      (at) => entries[Number(at.split(":")[1]) - 2]?.[0] ?? at,
    );
  };

  it("catches the exact strings the diver roster shipped before 2026-08-20", () => {
    expect(
      bundle("en-US", [
        ["noticeDeleted", "Diver archived. Their bookings stay on file."],
        ["viewRemoved", "Archived"],
        ["restore", "Unarchive"],
        ["removing", "Archiving…"],
      ]).sort(),
    ).toEqual(["noticeDeleted", "removing", "restore", "viewRemoved"]);
  });

  // The euphemism does not have to be one of the banned words: these shipped on the diver
  // record while the old guard passed (issue #779).
  it.each([
    ["the caption that would not say Delete", "Takes this diver off your active lists."],
    ["its twin on the way back", "Diver restored. They're back on your active lists."],
    [
      "the sentence AGENTS.md forbids by name",
      "Certification removed. It no longer counts toward readiness; its history is kept for records.",
    ],
    ["the shorter form of it", "Deleted. Kept for records."],
    ["a quoted word inside the string", 'Say "Retire" to take it off the list'],
    ["the other renamings", "Deactivate this course"],
    ["the storage word itself", "This is a soft delete"],
  ])("catches %s", (_label, value) => {
    expect(bundle("en-US", [["notice", value]])).toEqual(["notice"]);
  });

  // "Remove" is not banned, and must not be: it is right for taking something out of a
  // collection it belongs to.
  it.each([
    ["a landmark off a site's list", "Remove this landmark"],
    ["a photo out of a gallery", "Removed from the gallery."],
    ["a member out of a buddy team", "Remove Priya from this team"],
    ["a heading about lists that are active", "Your active lists"],
    [
      "the delete vocabulary the rule asks for",
      "No undo. Deleting them instead is the reversible option.",
    ],
  ])("leaves %s alone", (_label, value) => {
    expect(bundle("en-US", [["label", value]])).toEqual([]);
  });

  it("catches the key name too — it is what the next author reads first", () => {
    expect(bundle("en-US", [["archiveSite", "Delete site"]])).toEqual(["archiveSite"]);
  });

  it("catches a nested key, and holds a Spanish bundle's keys to the same list", () => {
    const file = "src/i18n/locales/es-ES/x.json";
    expect(
      refusals({ [file]: '{\n  "row": {\n    "retireGear": "Eliminar"\n  }\n}\n' }, "softDelete"),
    ).toEqual([`${file}:3`]);
  });

  it("catches the Spanish action forms", () => {
    expect(
      bundle("es-ES", [
        ["one", "Archivar"],
        ["two", "Archivando…"],
        ["three", "Desarchivar"],
        ["four", "Lo quitamos de tus listas activas."],
      ]).sort(),
    ).toEqual(["four", "one", "three", "two"]);
  });

  it("leaves `archivo` alone — it is the ordinary Spanish word for a file", () => {
    expect(
      bundle("es-ES", [
        ["a", "Guarda el archivo donde lo encuentres."],
        ["b", "44 archivos, con el número de filas de cada uno"],
        ["c", "Trae el archivo a DiveDay"],
        ["d", "Eliminar"],
        ["e", "Restaurar"],
      ]),
    ).toEqual([]);
  });

  it("fails a locale nobody has written a word list for, rather than passing it", () => {
    const file = "src/i18n/locales/pt-BR/x.json";
    expect(refusals({ [file]: '{\n  "a": "Excluir"\n}\n' }, "softDelete")).toEqual([`${file}:1`]);
  });

  it("leaves JSON outside the bundles alone", () => {
    expect(
      refusals({ "src/content/x.json": '{\n  "archived": "Archived"\n}\n' }, "softDelete"),
    ).toEqual([]);
  });
});

describe("sentryImports", () => {
  it("refuses a namespace import in a route", () => {
    const file = "src/app/api/cron/x/route.ts";
    expect(
      refusals(
        { [file]: 'import * as Sentry from "@sentry/nextjs";\nexport { Sentry };\n' },
        "sentryImports",
      ),
    ).toEqual([`${file}:1`]);
  });

  it("refuses named, default and mixed value imports", () => {
    expect(
      refusals(
        {
          "src/app/a.ts":
            'import { captureException } from "@sentry/nextjs";\nexport { captureException };\n',
          "src/app/b.tsx":
            'export const one = 1;\nimport Sentry from "@sentry/nextjs";\nexport { Sentry };\n',
          "src/app/c.ts":
            'import { type Breadcrumb, captureMessage } from "@sentry/nextjs";\nexport type { Breadcrumb };\nexport { captureMessage };\n',
        },
        "sentryImports",
      ),
    ).toEqual(["src/app/a.ts:1", "src/app/b.tsx:2", "src/app/c.ts:1"]);
  });

  it("refuses a re-export, named or whole", () => {
    expect(
      refusals(
        {
          "src/app/a.ts": 'export { captureException } from "@sentry/nextjs";\n',
          "src/app/b.ts": 'export * from "@sentry/nextjs";\n',
        },
        "sentryImports",
      ),
    ).toEqual(["src/app/a.ts:1", "src/app/b.ts:1"]);
  });

  it("leaves type imports, dynamic imports, tests, the browser re-export and other trees alone", () => {
    expect(
      refusals(
        {
          "src/app/observability.ts":
            'import type * as Sentry from "@sentry/nextjs";\nexport type S = typeof Sentry;\n',
          "src/app/types.ts":
            'import { type Breadcrumb, type ErrorEvent } from "@sentry/nextjs";\nexport type T = Breadcrumb | ErrorEvent;\n',
          "src/app/global-error.tsx":
            'export function report(e: unknown) {\n  import("@sentry/nextjs").then(({ captureException }) => captureException(e));\n}\n',
          "src/app/sentry-browser-sdk.ts": 'export { captureException } from "@sentry/nextjs";\n',
          "src/app/api/cron/x/route.test.ts":
            'import * as Sentry from "@sentry/nextjs";\nexport { Sentry };\n',
          "src/lib/platform/rate-limit.ts":
            'import * as Sentry from "@sentry/nextjs";\nexport { Sentry };\n',
        },
        "sentryImports",
      ),
    ).toEqual([]);
  });
});

describe("seatStatus", () => {
  it("refuses the clause on one line and split across lines", () => {
    const file = "src/features/x.ts";
    expect(
      refusals(
        {
          [file]:
            'export const a = and(eq(bookings.tripId, id), ne(bookings.status, "cancelled"));\nexport const b = ne(\n  bookings.status,\n  "cancelled",\n);\n',
        },
        "seatStatus",
      ),
    ).toEqual([`${file}:1`, `${file}:2`]);
  });

  it.each([
    ["through the namespace", 'ne(schema.bookings.status, "cancelled")'],
    ["as a negated match", 'not(eq(bookings.status, "cancelled"))'],
  ])("refuses the clause %s", (_name, clause) => {
    const file = "src/features/x.ts";
    expect(refusals({ [file]: `export const a = ${clause};\n` }, "seatStatus")).toEqual([
      `${file}:1`,
    ]);
  });

  it("leaves the named predicates, other statuses, the definition and tests alone", () => {
    expect(
      refusals(
        {
          "src/features/x.ts":
            'export const a = and(eq(bookings.tripId, id), seatNotCancelled);\nexport const b = ne(bookings.status, "no_show");\n',
          "src/db/trips/trips-queries.ts":
            'export const seatNotCancelled = ne(bookings.status, "cancelled");\n',
          "src/db/x.test.ts": 'export const a = ne(bookings.status, "cancelled");\n',
        },
        "seatStatus",
      ),
    ).toEqual([]);
  });
});

describe("openGraph", () => {
  it("refuses a block with its own words and no spread, one diagnostic per block", () => {
    expect(
      refusals(
        {
          "src/app/s/[shopSlug]/page.tsx":
            'export const metadata = {\n  title: "x",\n  openGraph: {\n    title: "x",\n    url: "/x",\n  },\n};\n',
          "src/app/b.ts":
            'export const a = { openGraph: { url: "/a" } };\nexport const b = { openGraph: { url: "/b" } };\n',
        },
        "openGraph",
      ),
    ).toEqual(["src/app/b.ts:1", "src/app/b.ts:2", "src/app/s/[shopSlug]/page.tsx:3"]);
  });

  it("leaves a spread of either constant, a property read and a longer key alone", () => {
    expect(
      refusals(
        {
          "src/app/a/page.tsx":
            'export const metadata = { openGraph: { ...openGraphSite, title: "x" } };\n',
          "src/app/b/page.tsx":
            'export const metadata = {\n  openGraph: {\n    images: [{ url: "/i", width: 1200 }],\n    ...sharedLinkCard,\n  },\n};\n',
          "src/app/c.ts":
            "export const site = (m) => m.openGraph?.siteName;\nexport const r = { resolvedOpenGraph: { title: 1 } };\n",
          "src/lib/x.ts": 'export const m = { openGraph: { title: "x" } };\n',
        },
        "openGraph",
      ),
    ).toEqual([]);
  });
});

describe("redirectSlugs", () => {
  it("refuses a Location template that interpolates the bare slug", () => {
    expect(
      refusals(
        {
          "src/app/shop/[shopSlug]/a/route.ts":
            "export const r = () =>\n  new Response(null, { headers: { Location: `/shop/${shopSlug}/waivers?notice=x` } });\n",
          "src/app/shop/[shopSlug]/b/route.ts":
            'export const r = () => new Response(null, { headers: { "Location": "/x" + `/${shopSlug}` } });\n',
        },
        "redirectSlugs",
      ),
    ).toEqual(["src/app/shop/[shopSlug]/a/route.ts:2", "src/app/shop/[shopSlug]/b/route.ts:1"]);
  });

  it("leaves shopPath, other interpolations and files that are not staff route handlers alone", () => {
    expect(
      refusals(
        {
          "src/app/shop/[shopSlug]/a/route.ts":
            'export const r = { Location: shopPath(shopSlug, "waivers") };\nexport const t = { Location: `${target}?x=${encodeURIComponent(token)}` };\n',
          "src/app/shop/[shopSlug]/a/page.tsx":
            "export const r = { Location: `/shop/${shopSlug}` };\n",
          "src/app/s/[shopSlug]/a/route.ts": "export const r = { Location: `/s/${shopSlug}` };\n",
        },
        "redirectSlugs",
      ),
    ).toEqual([]);
  });
});

describe("e2e specs import test and expect from ./fixtures", () => {
  it("refuses either name from @playwright/test in a spec, nested or renamed", () => {
    expect(
      refusals(
        {
          "e2e/a.spec.ts": 'import { test } from "@playwright/test";\ntest("x", async () => {});\n',
          "e2e/b.spec.ts": 'import { expect } from "@playwright/test";\nexport const e = expect;\n',
          "e2e/nested/c.spec.ts":
            'import { test as t } from "@playwright/test";\nt("x", async () => {});\n',
        },
        "noRestrictedImports",
      ),
    ).toEqual(["e2e/a.spec.ts:1", "e2e/b.spec.ts:1", "e2e/nested/c.spec.ts:1"]);
  });

  it("leaves other names, type imports, the fixtures and the helpers alone", () => {
    expect(
      refusals(
        {
          "e2e/a.spec.ts":
            'import { errors, type Page } from "@playwright/test";\nimport { test } from "./fixtures";\nexport type P = Page;\ntest("x", async () => {\n  void errors;\n});\n',
          "e2e/b.spec.ts": 'import type { Page } from "@playwright/test";\nexport type P = Page;\n',
          "e2e/fixtures.ts":
            'import { test as base, expect } from "@playwright/test";\nexport const test = base;\nexport { expect };\n',
          "e2e/helpers.ts":
            'import { expect } from "@playwright/test";\nexport const e = expect;\n',
        },
        "noRestrictedImports",
      ),
    ).toEqual([]);
  });
});

describe("actionInTry", () => {
  const client = (body) =>
    `"use client";\nimport { saveThing, other as save } from "@/app/actions/things";\nexport async function a() {\n${body}\n}\n`;

  it("refuses an imported server action awaited in a try whose catch swallows the redirect", () => {
    expect(
      refusals(
        {
          "src/components/A.tsx": client(
            "  try {\n    await saveThing(1);\n  } catch {\n    return null;\n  }",
          ),
          "src/app/shop/x/B.tsx": client(
            "  try {\n    return await save(1);\n  } catch (e) {\n    console.log(e);\n  } finally {\n    console.log(1);\n  }",
          ),
          "src/app/shop/x/C.tsx":
            '"use client";\nimport { saveThing } from "../save-actions";\nexport async function a() {\n  try {\n    await saveThing(1);\n  } catch {}\n}\n',
        },
        "actionInTry",
      ),
    ).toEqual(["src/app/shop/x/B.tsx:5", "src/app/shop/x/C.tsx:5", "src/components/A.tsx:5"]);
  });

  it("leaves callAction, a rethrowing catch, unrelated catches, server files and tests alone", () => {
    expect(
      refusals(
        {
          "src/components/A.tsx": client(
            "  const call = await callAction(() => saveThing(1));\n  return call;",
          ),
          "src/components/B.tsx": client(
            "  try {\n    await saveThing(1);\n  } catch (e) {\n    unstable_rethrow(e);\n  }",
          ),
          "src/components/C.tsx": client(
            '  try {\n    await navigator.clipboard.writeText("x");\n    localStorage.setItem("a", "b");\n  } catch {}\n  await saveThing(1);',
          ),
          "src/components/D.tsx":
            '"use client";\nimport { saveThing } from "./actions";\nexport async function a(draft: () => Promise<1>) {\n  try {\n    await draft();\n  } catch {}\n  return saveThing;\n}\n',
          "src/components/E.tsx":
            'import { saveThing } from "./actions";\nexport async function a() {\n  try {\n    await saveThing(1);\n  } catch {}\n}\n',
          "src/components/F.test.tsx": client("  try {\n    await saveThing(1);\n  } catch {}"),
        },
        "actionInTry",
      ),
    ).toEqual([]);
  });
});

describe("processEnv", () => {
  it.each([
    ["a key read", "export const a = process.env.CRON_SECRET;\n"],
    ["a bracket read", 'export const a = process.env["CRON_SECRET"];\n'],
    [
      "a public key read outside inlined-env",
      "export const a = process.env.NEXT_PUBLIC_RUM_REGION;\n",
    ],
    ["the bare object", "export const env = process.env;\n"],
    ["a default parameter", "export function f(env = process.env) {\n  return env;\n}\n"],
    [
      "env imported from Node",
      'import { env } from "node:process";\nexport const a = env.CRON_SECRET;\n',
    ],
    [
      "env imported from the bare module",
      'import { env } from "process";\nexport const a = env.CRON_SECRET;\n',
    ],
    [
      "the whole module imported",
      'import * as node from "node:process";\nexport const a = node.env.CRON_SECRET;\n',
    ],
    ["env pulled out of process", "const { env } = process;\nexport const a = env.CRON_SECRET;\n"],
  ])("refuses %s in src", (_name, source) => {
    expect(refusals({ "src/features/x/y.ts": source }, "processEnv")).toEqual([
      "src/features/x/y.ts:1",
    ]);
  });

  it.each(["src/app/x.tsx", "src/lib/x.ts", "src/db/x.ts", "src/test/x.ts", "src/i18n/x.ts"])(
    "covers %s",
    (file) => {
      expect(
        refusals({ [file]: "export const a = process.env.CRON_SECRET;\n" }, "processEnv"),
      ).toEqual([`${file}:1`]);
    },
  );

  it("leaves the env modules, the clock writer, the harness setup and tests alone", () => {
    const read = "export const a = process.env.CRON_SECRET;\n";
    expect(
      refusals(
        {
          "src/lib/platform/env.ts": read,
          "src/lib/platform/inlined-env.ts": read,
          "src/features/platform/test-clock.ts": read,
          "src/test/global-setup.ts": read,
          "src/test/db-template-profile.ts": read,
          "src/test/setup.ts": read,
          "src/lib/x.test.ts": read,
          "src/lib/x.ts":
            'import { readEnv } from "@/lib/platform/env";\nexport const a = readEnv("CRON_SECRET");\n// process.env.CRON_SECRET\n',
        },
        "processEnv",
      ),
    ).toEqual([]);
  });
});

describe("harnessSwitch", () => {
  it.each([
    ["a member read", "export const a = (env: Environment) => env.DIVEDAY_E2E;\n"],
    ["a bracket read", 'export const a = (env: Environment) => env["DIVEDAY_CLOCK"];\n'],
    ["a read off any object", 'export const a = settings.DIVEDAY_E2E === "1";\n'],
    [
      "a destructured read",
      "export const a = ({ DIVEDAY_CLOCK }: Environment) => DIVEDAY_CLOCK;\n",
    ],
    ["a renamed destructured read", "export const a = ({ DIVEDAY_E2E: on }: Environment) => on;\n"],
  ])("refuses %s", (_name, source) => {
    expect(refusals({ "src/lib/x.ts": source }, "harnessSwitch")).toEqual(["src/lib/x.ts:1"]);
  });

  it("leaves runtimeMode, the clock writer, the test harness, tests and longer names alone", () => {
    const read = "export const a = (env: Environment) => env.DIVEDAY_E2E;\n";
    expect(
      refusals(
        {
          "src/lib/platform/runtime-mode.ts": read,
          "src/features/platform/test-clock.ts": read,
          "src/test/x.ts": read,
          "src/lib/x.test.ts": read,
          "src/lib/y.ts":
            "export const a = (env: Environment) => env.DIVEDAY_E2E_SECRET;\n// env.DIVEDAY_E2E\n",
        },
        "harnessSwitch",
      ),
    ).toEqual([]);
  });
});

describe("envType", () => {
  it.each([
    [
      "a loose record parameter",
      "export function f(env: Readonly<Record<string, string | undefined>>) {}\n",
    ],
    ["a process-env parameter", "export function f(env: NodeJS.ProcessEnv) {}\n"],
    ["a widened Environment", "export function f(env: Environment & { EXTRA?: string }) {}\n"],
    ["an options property", "export type Options = { env?: Record<string, string> };\n"],
    ["an annotated variable", "export const env: Record<string, string> = {};\n"],
  ])("refuses %s", (_name, source) => {
    expect(refusals({ "src/features/x/y.ts": source }, "envType")).toEqual([
      "src/features/x/y.ts:1",
    ]);
  });

  it("leaves Environment, an inferred env, other names, the worker, the clock writer and tests alone", () => {
    const loose = "export function f(env: Record<string, string>) {}\n";
    expect(
      refusals(
        {
          "src/lib/a.ts":
            "export function f(env: Environment = liveEnvironment(), options: { env?: Environment } = {}) {\n  const local = options.env ?? env;\n  const env2: Record<string, string> = {};\n  return [local, env2];\n}\nexport const env = liveEnvironment();\n",
          "src/worker/x.ts": loose,
          "src/features/platform/test-clock.ts": loose,
          "src/lib/x.test.ts": loose,
        },
        "envType",
      ),
    ).toEqual([]);
  });
});
