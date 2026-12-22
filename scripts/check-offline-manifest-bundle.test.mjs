import { describe, expect, it } from "vitest";
import {
  bundleProblems,
  FALLBACK,
  isViewFile,
  MODULE,
  staffNamespacesIn,
  TRANSLATOR,
  VIEW,
} from "./check-offline-manifest-bundle.mjs";

const KNOWN = [
  "manifest",
  "shared",
  "bookings",
  "gear",
  "orders",
  "trips",
  "divers",
  ...Array.from({ length: 16 }, (_, index) => `ns${String.fromCharCode(97 + index)}`),
];
const SECTION = "src/features/boarding/offline-manifest/TripFoot.tsx";
const HELPER = "src/i18n/staff-participant-labels.ts";
const LOCALE_IMPORTS = [
  'import enManifest from "./locales/en-US/staff/manifest.json";',
  'import enShared from "./locales/en-US/staff/shared.json";',
  'import enWords from "./locales/en-US/words.json";',
  'import esManifest from "./locales/es-ES/staff/manifest.json";',
  'import esShared from "./locales/es-ES/staff/shared.json";',
  'import esWords from "./locales/es-ES/words.json";',
].join("\n");

function tree(overrides = {}) {
  return {
    [VIEW]: [
      'import { staffSoulsOnBoardLine } from "@/i18n/staff-participant-labels";',
      "/** the copy decides what `bookings.status` was when the copy was taken */",
      'const heading = t("manifest.emergency.heading");',
    ].join("\n"),
    [SECTION]:
      "// `orders.title` in a line comment is prose too\nconst s = t(`shared.readiness.status.${status}`);",
    [HELPER]: 'export const line = (t) => t("manifest.souls");',
    [MODULE]: `${LOCALE_IMPORTS}\nimport { manifestTranslatorOver } from "./manifest-translator";`,
    [TRANSLATOR]:
      'import type enManifest from "./locales/en-US/staff/manifest.json";\nimport { messageFallback } from "./message-fallback";',
    [FALLBACK]: "export function messageFallback() {}",
    ...overrides,
  };
}

function problems(overrides) {
  const sources = tree(overrides);
  return bundleProblems({
    viewFiles: [VIEW, SECTION],
    read: (file) => sources[file] ?? "",
    exists: (file) => Object.hasOwn(sources, file),
    known: KNOWN,
  });
}

describe("staffNamespacesIn", () => {
  it("reads keys in quotes and backticks, and not prose in comments, URLs or diver keys", () => {
    const found = staffNamespacesIn(
      [
        "/** the copy decides what `bookings.status` was when the copy was taken */",
        "// `orders.title` in a line comment is prose too",
        'const key = "gear.title";',
        "const built = t(`trips.${kind}`);",
        'const url = "https://example.test/x";',
        'const diver = "trip.title";',
      ].join("\n"),
      KNOWN,
    );
    expect(found.map((entry) => entry.namespace)).toEqual(["gear", "trips"]);
  });
});

describe("bundleProblems", () => {
  it("leaves the shipped tree alone", () => {
    expect(problems({})).toEqual([]);
  });

  it("refuses a helper the view imports reaching a namespace the module does not ship, with file and line", () => {
    const found = problems({
      [VIEW]: `${tree()[VIEW]}\nimport { buddyTeamLabelText } from "@/i18n/buddy-labels";`,
      "src/i18n/buddy-labels.ts": 'export const label = (t) =>\n  t("gear.title");',
    });
    expect(found).toEqual([
      expect.stringContaining(
        'src/i18n/buddy-labels.ts:2: "gear.title" is reachable from the offline manifest',
      ),
    ]);
  });

  it("refuses an interpolated key in a section built from an unshipped namespace", () => {
    const found = problems({ [SECTION]: `${tree()[SECTION]}\nconst g = t(\`gear.\${kind}\`);` });
    expect(found.some((p) => p.startsWith(`${SECTION}:3: \`gear.\${kind}\``))).toBe(true);
  });

  it("refuses a shipped namespace nothing reaches", () => {
    const found = problems({
      [SECTION]: "const s = 1;",
      [HELPER]: 'export const line = (t) => t("manifest.souls");',
    });
    expect(found).toContain(
      `${MODULE}: ships "shared", which the offline manifest never reaches; drop it from the bundle and from SHIPPED.`,
    );
  });

  it("refuses wording inside the shared translator, which the live page would download twice over", () => {
    const found = problems({
      [TRANSLATOR]:
        'import { messageFallback } from "./message-fallback";\nimport es from "./locales/es-ES/words.json";',
    });
    expect(found).toEqual([expect.stringContaining(`${TRANSLATOR}:2: imports wording`)]);
  });

  it("refuses the full staff bundle in a view file, in the module, and an import in the fallback", () => {
    const found = problems({
      [SECTION]: `${tree()[SECTION]}\nimport { staffTranslator } from "@/i18n/staff-messages";`,
      [MODULE]: `${tree()[MODULE]}\nimport { staffTranslator } from "./staff-messages";`,
      [FALLBACK]: 'import { x } from "./settings";\nexport function messageFallback() {}',
    });
    expect(found).toEqual(
      expect.arrayContaining([
        expect.stringContaining(`${SECTION}:3: imports the full staff bundle`),
        expect.stringContaining(`${MODULE}:8: imports the full staff bundle`),
        expect.stringContaining(`${FALLBACK}:1: imports a module`),
      ]),
    );
  });

  it("refuses a seventh locale import and a module that skips the shared translator", () => {
    const found = problems({
      [MODULE]: `${LOCALE_IMPORTS}\nimport enTrips from "./locales/en-US/staff/trips.json";`,
    });
    expect(found).toEqual([
      `${MODULE}: no longer imports ./manifest-translator.`,
      expect.stringContaining(`${MODULE}: 7 locale imports, expected 6`),
    ]);
  });

  it("refuses a view whose own files read only one namespace", () => {
    const found = problems({ [SECTION]: "const s = 1;" });
    expect(found).toEqual([
      expect.stringContaining('ships "shared", which the offline manifest never reaches'),
      expect.stringContaining("the view's own files read manifest, expected manifest, shared"),
    ]);
  });

  it("refuses a broken scan rather than passing on nothing", () => {
    const sources = tree({ [VIEW]: "const nothing = 1;", [SECTION]: "", [HELPER]: "" });
    const found = bundleProblems({
      viewFiles: [VIEW, SECTION],
      read: (file) => sources[file] ?? "",
      exists: (file) => Object.hasOwn(sources, file),
      known: KNOWN.slice(0, 20),
    });
    expect(found).toEqual(
      expect.arrayContaining([
        expect.stringContaining("20 staff namespaces found"),
        expect.stringContaining("the import scan found no @/i18n modules"),
        expect.stringContaining("found no staff keys at all"),
      ]),
    );
  });

  it("reads only the non-test source files of the view's folder", () => {
    expect(isViewFile("TripFoot.tsx")).toBe(true);
    expect(isViewFile("status-line.ts")).toBe(true);
    expect(isViewFile("TripFoot.test.tsx")).toBe(false);
    expect(isViewFile("README.md")).toBe(false);
  });
});
