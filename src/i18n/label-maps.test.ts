import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { MediaDeletionKind, PaymentOperationKind } from "@/db/schema";
import { boatWorkText } from "@/features/crew-and-boats/boat-work/labels";
import type { BoatWorkCode } from "@/features/crew-and-boats/boat-work/rules";
import {
  DIVER_DIVE_INTENT_KEYS,
  DIVER_RE_ENTRY_KEYS,
  STAFF_RE_ENTRY_KEYS,
  staffDiveIntentLine,
} from "@/features/trips/dive-intent/labels";
import { BLOCKER_CATEGORY } from "@/lib/boarding/readiness";
import { ROLL_CALL_GAP_KINDS } from "@/lib/boarding/roll-call-gaps";
import {
  type ReviewModerationLineCode,
  SHOP_ACTIVITY_KINDS,
  type TripChangeLineCode,
} from "@/lib/shop-setup/shop-activity";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { DIVE_SITE_DIFFICULTIES } from "@/lib/sites/dive-site-difficulty";
import { SEA_STATES, WIND_STATES } from "@/lib/sites/marine-forecast";
import type { TemperatureUnit } from "@/lib/sites/temperature-units";
import { DIVE_INTENTS } from "@/lib/trips/dive-intent";
import { PLAN_CHANGE_REASONS } from "@/lib/trips/plan-change";
import { stripComments } from "@/test/source";
import { labelModuleSources, messageKeyMaps } from "../../scripts/label-map-source.mjs";
import { SHOP_ACTIVITY_KIND_KEYS, shopActivityLineText } from "./activity-labels";
import {
  CLOSEOUT_STATUS_KEYS,
  closeoutDepartureDetailText,
  planChangeText,
} from "./closeout-labels";
import { diveSiteDifficultyLabel } from "./dive-site-labels";
import { codeRows, everyCodeOf, type LabelMapCase } from "./label-map-test-fixtures";
import { BOARDING_LABEL_MAP_CASES } from "./label-maps-boarding-test-fixtures";
import { BUDDY_LABEL_MAP_CASES } from "./label-maps-buddy-test-fixtures";
import { GEAR_LABEL_MAP_CASES } from "./label-maps-gear-test-fixtures";
import { PLACE_LABEL_MAP_CASES, PLACE_SAME_IN_BOTH } from "./label-maps-place-test-fixtures";
import { diverTranslator } from "./messages";
import {
  DIVER_CERT_LEVEL_KEYS,
  NEXT_DIVE_REASON_KEYS,
  RECAP_PULSE_CATEGORY_KEYS,
  STAFF_PULSE_CATEGORY_KEYS,
} from "./next-dive-labels";
import { DEFAULT_DIVER_LOCALE, DIVER_LOCALES } from "./settings";
import { staffTranslator } from "./staff-messages";
import { STAFF_ROLE_LABEL_KEYS, staffRoleLabel } from "./staff-role-labels";
import {
  CERTIFICATION_NEXT_KEYS,
  SIGN_NEXT_KEYS,
  THREAD_STEP_NEXT_KEYS,
  THREAD_STEP_STATE_KEYS,
  THREAD_STEP_TITLE_KEYS,
} from "./thread-labels";
import {
  ACTION_KIND_KEYS,
  blockerActionLabelText,
  blockerItemText,
  blockerRowText,
} from "./today-labels";
import { mediaDeletionKindText, stuckOperationKindText } from "./today-office-labels";
import {
  depthText,
  diveSiteDepthText,
  seaStateText,
  temperatureText,
  windText,
} from "./unit-labels";

/**
 * **Every code-to-message-key map in this directory, rendered**.
 *
 * A `Record<Code, StaffMessageKey>` proves every code has a valid key name.
 * It does not prove that the key a code is mapped **to** resolves to a
 * sentence, and `pnpm check:locale` deliberately does not either — its own doc
 * comment scopes it to "what is extracted is translated", which is a
 * comparison of two JSON files and renders nothing. So the gap is invisible
 * from both ends, and `readiness-labels.ts` — the module AGENTS.md names as the
 * pattern every other one copies — sat inside it.
 *
 * ## What this actually catches, and what was already covered
 *
 * Less than "no proof at all" suggests, and saying so is the point of writing
 * it down rather than discovering it later. `DiverMessageKey` is
 * `Parameters<DiverTranslator>[0]`, typed against the **English** bundle, so a
 * mapped key always exists in en-US; `check:locale` then holds es-ES to the
 * same keys with the same ICU placeholders; `icu-messages.test.ts` compiles
 * every message in every bundle. Three things are left over, and all three end
 * up on a screen:
 *
 * 1. **A key whose message interpolates, reached by a resolver that fills
 *    nothing.** `translatorOnError` rethrows outside production
 *    (`src/i18n/on-error.ts`), so rendering every code here is what turns that
 *    into a failing test rather than a brace on a manifest in production. This
 *    is the assertion that carries the file: dropping the `{specialty}` params
 *    for one readiness blocker fails three of its cases with the ICU error.
 * 2. **English sitting in the es-ES bundle.** A missing es-ES key falls back to
 *    the *English* string rather than throwing, so "not empty" is satisfied by
 *    a bundle with no translation in it. Only comparing the two locales sees it.
 * 3. **A private map nobody has a door to.** Twenty-eight of the maps below are
 *    not exported; they are reached here through the resolver the app calls,
 *    which is also the only way the interpolation those resolvers do gets
 *    exercised. Exporting one to reach it would change a module's public
 *    surface to suit a test, so none of them is exported.
 *
 * ## Every map, not most of them
 *
 * Every map in the directory has a row, with no deferral list. The scan at the
 * bottom has no allowlist, and holds the table to the map count as well as the
 * names, so a row left behind by a deleted map fails too. A map keyed by
 * `string` is keyed on its closed source instead: `today-office-labels.ts`'s two
 * Today-queue maps read the `payment_operation_kind` and `media_deletion_kind`
 * pg enums, which is how a stuck `shop_logo` deletion was found printing its
 * raw enum value.
 *
 * The failure the issue opens with — a code mapped to the **wrong real key** —
 * is caught by none of that on its own: a wrong-but-real key renders a
 * perfectly good sentence. What narrows it is that a compound code never
 * renders as itself, plus the fact that the table is a reviewable list of
 * every map in the directory — which is the form a reviewer can check a
 * mapping against and a guard cannot.
 *
 * ## Why a test file and not a guard beside `scripts/check-locale.mjs`
 *
 * That script reads JSON with `readFile` and never imports TypeScript or runs
 * ICU, so a guard beside it would have to regex TS source for map literals and
 * still could not format a message — i.e. it could not make assertion 1 at all.
 * The half a guard *is* good at — noticing a map nobody thought to cover — is kept as the textual
 * scan at the bottom of this file, which is cheap enough to live beside the thing it guards.
 *
 * Plural output is `count-agreement.test.ts`'s job and is not restated here;
 * the counted sentences below are rendered at one representative count.
 */

const BOAT_WORK_CODES = everyCodeOf<BoatWorkCode>({
  missing_sizes: true,
  ungated_nitrox: true,
  missing_contact: true,
  open_orders: true,
});

const REVIEW_MODERATION_LINES = everyCodeOf<ReviewModerationLineCode>({
  published: true,
  hidden: true,
});

const TRIP_CHANGE_LINES = everyCodeOf<TripChangeLineCode>({
  meeting_point: true,
  conditions: true,
  site_change: true,
});

const DEPTH_UNITS = everyCodeOf<DepthUnit>({ meters: true, feet: true });

const TEMPERATURE_UNITS = everyCodeOf<TemperatureUnit>({ celsius: true, fahrenheit: true });

/**
 * **The two maps that were keyed by `string`, now keyed by their enum.** The
 * issue that folded these rows in called deciding their codes the one
 * judgement call, because `Record<string, StaffMessageKey>` has no codes a
 * compiler can name and the keys of the literal only ever prove the rows
 * somebody already wrote. Both had a closed source of truth already — the
 * `payment_operation_kind` and `media_deletion_kind` pg enums — so the answer
 * was to key the maps on those rather than to assert the weaker thing here.
 * missing kinds were reachable, which is what the weaker assertion would have
 * missed.
 */
const PAYMENT_OPERATION_KINDS = everyCodeOf<PaymentOperationKind>({
  checkout_session: true,
  invoice: true,
  refund: true,
});

const MEDIA_DELETION_KINDS = everyCodeOf<MediaDeletionKind>({
  course_photo: true,
  recap_photo: true,
  certification_card: true,
  waiver_document: true,
  dive_site_photo: true,
  shop_logo: true,
  shop_hero: true,
  staff_profile: true,
  boat_photo: true,
  arrival_photo: true,
  payment_receipt: true,
});

/** Every fact a next-dive reason sentence can name, so one object covers all five. */
const NEXT_DIVE_FACTS = { site: "Blue Hole", course: "Advanced Open Water", lens: "drift" };

const CASES: readonly LabelMapCase[] = [
  {
    module: "activity-labels.ts",
    map: "REVIEW_LINE_KEYS",
    rows: codeRows(REVIEW_MODERATION_LINES, (locale, code) =>
      shopActivityLineText(staffTranslator(locale), {
        source: "review",
        code,
        params: null,
        actorName: "Dana",
      }),
    ),
  },
  {
    module: "activity-labels.ts",
    map: "TRIP_CHANGE_LINE_KEYS",
    rows: codeRows(TRIP_CHANGE_LINES, (locale, code) =>
      shopActivityLineText(staffTranslator(locale), {
        source: "trip_change",
        code,
        params: null,
        actorName: "Dana",
      }),
    ),
  },
  {
    module: "activity-labels.ts",
    map: "SHOP_ACTIVITY_KIND_KEYS",
    rows: codeRows(SHOP_ACTIVITY_KINDS, (locale, kind) =>
      staffTranslator(locale)(SHOP_ACTIVITY_KIND_KEYS[kind]),
    ),
  },
  {
    module: "../features/crew-and-boats/boat-work/labels.ts",
    map: "BOAT_WORK_KEYS",
    rows: codeRows(BOAT_WORK_CODES, (locale, code) =>
      boatWorkText(staffTranslator(locale), { code, count: 2, tone: "work" }),
    ),
  },
  ...BUDDY_LABEL_MAP_CASES,
  ...PLACE_LABEL_MAP_CASES,
  {
    module: "closeout-labels.ts",
    map: "CLOSEOUT_STATUS_KEYS",
    rows: codeRows(keysOf(CLOSEOUT_STATUS_KEYS), (locale, status) =>
      staffTranslator(locale)(CLOSEOUT_STATUS_KEYS[status]),
    ),
  },
  {
    module: "closeout-labels.ts",
    map: "GAP_DETAIL_KEYS",
    // Private, and every one of its six sentences interpolates both a count
    // and a dive number — the case a bundle comparison cannot see at all.
    rows: codeRows(keysOf(ROLL_CALL_GAP_KINDS), (locale, gapReason) =>
      closeoutDepartureDetailText(
        staffTranslator(locale),
        { status: "unreconciled", gapReason, uncounted: 2, diveNumber: 1 },
        "4:30 PM",
      ),
    ),
  },
  {
    module: "closeout-labels.ts",
    map: "PLAN_CHANGE_REASON_KEYS",
    rows: codeRows(PLAN_CHANGE_REASONS, (locale, reasonCode) =>
      planChangeText(staffTranslator(locale), locale, [
        { diveNumber: 1, siteName: "Blue Hole", reasonCode },
      ]),
    ),
  },
  {
    module: "../features/trips/dive-intent/labels.ts",
    map: "DIVER_DIVE_INTENT_KEYS",
    rows: codeRows(keysOf(DIVER_DIVE_INTENT_KEYS), (locale, intent) =>
      diverTranslator(locale)(DIVER_DIVE_INTENT_KEYS[intent]),
    ),
  },
  {
    module: "../features/trips/dive-intent/labels.ts",
    map: "DIVER_RE_ENTRY_KEYS",
    rows: codeRows(keysOf(DIVER_RE_ENTRY_KEYS), (locale, ask) =>
      diverTranslator(locale)(DIVER_RE_ENTRY_KEYS[ask]),
    ),
  },
  {
    module: "../features/trips/dive-intent/labels.ts",
    map: "STAFF_RE_ENTRY_KEYS",
    rows: codeRows(keysOf(STAFF_RE_ENTRY_KEYS), (locale, ask) =>
      staffTranslator(locale)(STAFF_RE_ENTRY_KEYS[ask]),
    ),
  },
  {
    module: "../features/trips/dive-intent/labels.ts",
    map: "STAFF_DIVE_INTENT_KEYS",
    rows: codeRows(DIVE_INTENTS, (locale, intent) =>
      staffDiveIntentLine(staffTranslator(locale), [{ intent, count: 2 }], locale),
    ),
  },
  {
    module: "dive-site-labels.ts",
    map: "DIFFICULTY_KEYS",
    rows: codeRows(DIVE_SITE_DIFFICULTIES, (locale, difficulty) =>
      diveSiteDifficultyLabel(difficulty, diverTranslator(locale)),
    ),
  },
  {
    module: "next-dive-labels.ts",
    map: "NEXT_DIVE_REASON_KEYS",
    // Four of the five sentences name a fact, and the recap passes all three
    // placeholders on every branch — so one params object covers the map, the
    // same way `next-dive-labels.test.ts` does it.
    rows: codeRows(keysOf(NEXT_DIVE_REASON_KEYS), (locale, reason) =>
      diverTranslator(locale)(NEXT_DIVE_REASON_KEYS[reason], NEXT_DIVE_FACTS),
    ),
  },
  {
    module: "next-dive-labels.ts",
    map: "DIVER_CERT_LEVEL_KEYS",
    rows: codeRows(keysOf(DIVER_CERT_LEVEL_KEYS), (locale, level) =>
      diverTranslator(locale)(DIVER_CERT_LEVEL_KEYS[level]),
    ),
  },
  {
    module: "next-dive-labels.ts",
    map: "RECAP_PULSE_CATEGORY_KEYS",
    rows: codeRows(keysOf(RECAP_PULSE_CATEGORY_KEYS), (locale, category) =>
      diverTranslator(locale)(RECAP_PULSE_CATEGORY_KEYS[category]),
    ),
  },
  {
    module: "next-dive-labels.ts",
    map: "STAFF_PULSE_CATEGORY_KEYS",
    rows: codeRows(keysOf(STAFF_PULSE_CATEGORY_KEYS), (locale, category) =>
      staffTranslator(locale)(STAFF_PULSE_CATEGORY_KEYS[category]),
    ),
  },
  {
    module: "staff-role-labels.ts",
    map: "STAFF_ROLE_LABEL_KEYS",
    rows: codeRows(keysOf(STAFF_ROLE_LABEL_KEYS), (locale, role) =>
      staffRoleLabel(staffTranslator(locale), role),
    ),
  },
  {
    module: "thread-labels.ts",
    map: "THREAD_STEP_TITLE_KEYS",
    rows: codeRows(keysOf(THREAD_STEP_TITLE_KEYS), (locale, step) =>
      diverTranslator(locale)(THREAD_STEP_TITLE_KEYS[step]),
    ),
  },
  {
    module: "thread-labels.ts",
    map: "THREAD_STEP_NEXT_KEYS",
    rows: codeRows(keysOf(THREAD_STEP_NEXT_KEYS), (locale, step) =>
      diverTranslator(locale)(THREAD_STEP_NEXT_KEYS[step]),
    ),
  },
  {
    module: "thread-labels.ts",
    map: "CERTIFICATION_NEXT_KEYS",
    rows: codeRows(keysOf(CERTIFICATION_NEXT_KEYS), (locale, code) =>
      diverTranslator(locale)(CERTIFICATION_NEXT_KEYS[code]),
    ),
  },
  {
    module: "thread-labels.ts",
    map: "SIGN_NEXT_KEYS",
    rows: codeRows(keysOf(SIGN_NEXT_KEYS), (locale, code) =>
      diverTranslator(locale)(SIGN_NEXT_KEYS[code]),
    ),
  },
  {
    module: "thread-labels.ts",
    map: "THREAD_STEP_STATE_KEYS",
    rows: codeRows(keysOf(THREAD_STEP_STATE_KEYS), (locale, state) =>
      diverTranslator(locale)(THREAD_STEP_STATE_KEYS[state]),
    ),
  },
  {
    module: "today-labels.ts",
    map: "ACTION_KIND_KEYS",
    rows: codeRows(keysOf(ACTION_KIND_KEYS), (locale, kind) =>
      staffTranslator(locale)(ACTION_KIND_KEYS[kind]),
    ),
  },
  {
    module: "today-labels.ts",
    map: "BLOCKER_ACTION_LABEL_KEYS",
    // The singular verb on a row that fixes one diver in place.
    rows: codeRows(keysOf(BLOCKER_CATEGORY), (locale, code) =>
      blockerActionLabelText(staffTranslator(locale), code),
    ),
  },
  {
    module: "today-labels.ts",
    map: "BLOCKER_ROW_KEYS",
    // A Today row's few words per blocker, for one diver.
    rows: codeRows(keysOf(BLOCKER_CATEGORY), (locale, code) =>
      blockerRowText(staffTranslator(locale), { code, params: { specialty: "deep" } }),
    ),
  },
  {
    module: "today-labels.ts",
    map: "BLOCKER_ITEM_KEYS",
    // A blocker's short name among the items of one diver's row.
    rows: codeRows(keysOf(BLOCKER_CATEGORY), (locale, code) =>
      blockerItemText(staffTranslator(locale), { code, params: { specialty: "deep" } }),
    ),
  },
  {
    module: "today-office-labels.ts",
    map: "STUCK_OPERATION_KIND_KEYS",
    rows: codeRows(PAYMENT_OPERATION_KINDS, (locale, kind) =>
      stuckOperationKindText(staffTranslator(locale), kind),
    ),
  },
  {
    module: "today-office-labels.ts",
    map: "MEDIA_DELETION_KIND_KEYS",
    rows: codeRows(MEDIA_DELETION_KINDS, (locale, kind) =>
      mediaDeletionKindText(staffTranslator(locale), kind),
    ),
  },
  {
    module: "unit-labels.ts",
    map: "DEPTH_UNIT_KEYS",
    rows: codeRows(DEPTH_UNITS, (locale, unit) => depthText(diverTranslator(locale), 18, unit)),
  },
  {
    module: "unit-labels.ts",
    map: "DEPTH_RANGE_KEYS",
    rows: codeRows(DEPTH_UNITS, (locale, unit) =>
      diveSiteDepthText(diverTranslator(locale), { depthMinMeters: 6, maxDepthMeters: 18 }, unit),
    ),
  },
  {
    module: "unit-labels.ts",
    map: "TEMPERATURE_UNIT_KEYS",
    rows: codeRows(TEMPERATURE_UNITS, (locale, unit) =>
      temperatureText(diverTranslator(locale), 24, unit),
    ),
  },
  {
    module: "unit-labels.ts",
    map: "SEA_STATE_KEYS",
    rows: codeRows(
      SEA_STATES,
      (locale, state) => seaStateText(diverTranslator(locale), state).label,
    ),
  },
  {
    module: "unit-labels.ts",
    map: "SEA_STATE_DETAIL_KEYS",
    rows: codeRows(
      SEA_STATES,
      (locale, state) => seaStateText(diverTranslator(locale), state).detail,
    ),
  },
  {
    module: "unit-labels.ts",
    map: "WIND_STATE_KEYS",
    rows: codeRows(WIND_STATES, (locale, state) => windText(diverTranslator(locale), state).label),
  },
  {
    module: "unit-labels.ts",
    map: "WIND_STATE_DETAIL_KEYS",
    rows: codeRows(WIND_STATES, (locale, state) => windText(diverTranslator(locale), state).detail),
  },
  ...BOARDING_LABEL_MAP_CASES,
  ...GEAR_LABEL_MAP_CASES,
];

/** `Object.keys` that keeps the key type, for a map the domain layer proved exhaustive. */
function keysOf<Code extends string>(map: Record<Code, unknown>): readonly Code[] {
  return Object.keys(map) as Code[];
}

/**
 * **`MAP.code` for every label that is the same string in both locales, and
 * why.** Each one is a proper noun or a loanword the Spanish diving world uses
 * untranslated, and the reason is per entry because a blanket exemption is how
 * the untranslated-Spanish catch gets given away.
 *
 * Asserted as *equal*, not merely skipped: if a translator ever decides one of
 * these does have a Spanish form, this file says so in one failing line and the
 * fix is deleting the entry.
 *
 * **This list stays now that `check:locale` counts identical values too**,
 * because the two make different claims. That guard compares
 * two bundle *values*; this compares two *rendered* labels, and a resolver
 * sits between them — it interpolates, it translates a second code into a
 * placeholder, and `KIND_SOURCES` redirects half its codes into another
 * module's keys. Two identical bundle values are therefore neither necessary
 * nor sufficient for the label a reader sees being identical, and the guard
 * cannot address a code at all: it knows `shared.compass.n`, not
 * `COMPASS_KEYS.n`. The guard carries the bundle-wide fact and its own
 * per-key reasons; this carries the per-code one. Neither is the other's
 * baseline.
 */
const SAME_IN_BOTH_LOCALES = new Map<string, string>([
  // The agency course names, which Spanish-speaking shops use in English —
  // `rescue` is the exception and is translated ("Buceador de Rescate").
  ["CERTIFICATION_LEVEL_KEYS.open_water", "course name, used untranslated"],
  ["CERTIFICATION_LEVEL_KEYS.advanced_open_water", "course name, used untranslated"],
  ["CERTIFICATION_LEVEL_KEYS.divemaster", "course name, used untranslated"],
  ["CERTIFICATION_LEVEL_KEYS.instructor", "course name, used untranslated"],
  ["DIVER_CERTIFICATION_LEVEL_KEYS.open_water", "course name, used untranslated"],
  ["DIVER_CERTIFICATION_LEVEL_KEYS.advanced_open_water", "course name, used untranslated"],
  ["DIVER_CERTIFICATION_LEVEL_KEYS.divemaster", "course name, used untranslated"],
  ["DIVER_CERTIFICATION_LEVEL_KEYS.instructor", "course name, used untranslated"],
  // Training-agency acronyms: brand names, and `other` is the one real word in
  // the map — which is the whole reason the map is bundled at all.
  ["DIVER_CERTIFICATION_AGENCY_KEYS.padi", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.ssi", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.naui", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.sdi", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.tdi", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.cmas", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.raid", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.gue", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.bsac", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.nss_cds", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.nacd", "agency acronym"],
  ["DIVER_CERTIFICATION_AGENCY_KEYS.iantd", "agency acronym"],
  ...PLACE_SAME_IN_BOTH,
  // The gear register's brand and initialism, and the prep list's own copy of
  // the first — one word, resolved through two maps.
  ["KIND_SOURCES.gopro", "brand name"],
  ["PIECE_KEYS.gopro", "brand name"],
  ["KIND_SOURCES.dpv", "initialism, used untranslated"],
  ["RENTAL_ITEM_LABEL_KEYS.gopro", "brand name"],
  ["RENTAL_ITEM_KEYS.gopro", "brand name"],
  // The diver bundle's copy of the same ladder the staff bundle allowlists
  // above, `rescue` excepted the same way.
  ["DIVER_CERT_LEVEL_KEYS.open_water", "course name, used untranslated"],
  ["DIVER_CERT_LEVEL_KEYS.advanced_open_water", "course name, used untranslated"],
  ["DIVER_CERT_LEVEL_KEYS.divemaster", "course name, used untranslated"],
  ["DIVER_CERT_LEVEL_KEYS.instructor", "course name, used untranslated"],
  // The two staff rungs whose Spanish is the English. "Instructor" is the
  // Spanish word, and `es-ES/README.md` settled "Divemaster" untranslated the
  // way the certification ladder above is. The rung added beside them, on the
  // other hand, is genuinely translated — "Asistente de instructor" — so it is
  // deliberately absent here and asserted as different.
  ["STAFF_ROLE_LABEL_KEYS.instructor", "the same word in both languages"],
  ["STAFF_ROLE_LABEL_KEYS.divemaster", "rating name, used untranslated"],
  // The diver's own chip for the same category *is* translated ("La sesión
  // informativa"); the staff panel's one-word version keeps the loanword a
  // crew says out loud.
  ["STAFF_PULSE_CATEGORY_KEYS.briefing", "loanword the Spanish diving world uses"],
  // A gas and a processor.
  ["ACTION_KIND_KEYS.nitrox_gate", "gas name, used untranslated"],
  ["ACTION_KIND_KEYS.stuck_payment_operation", "the processor’s brand name"],
  // The abbreviation is the whole message — "{value} m" carries no word to
  // translate. The spelled-out forms (`course.depthUnits.*`) do, and differ.
  ["DEPTH_UNIT_KEYS.meters", "the unit’s abbreviation, and the template is nothing else"],
  ["DEPTH_UNIT_KEYS.feet", "the unit’s abbreviation, and the template is nothing else"],
  ["DEPTH_RANGE_KEYS.meters", "two numbers and the unit’s abbreviation, nothing else"],
  ["DEPTH_RANGE_KEYS.feet", "two numbers and the unit’s abbreviation, nothing else"],
]);

/** A rendered label that is nothing but a dotted key — what a missing key renders as. */
const BARE_KEY = /^[A-Za-z][\w]*(\.[\w]+)+$/;

const OTHER_LOCALES = DIVER_LOCALES.filter((locale) => locale !== DEFAULT_DIVER_LOCALE);

describe.each(CASES)("$module › $map", ({ rows, map }) => {
  it("has a code to render at all", () => {
    // Guards the guard: a map whose code list went empty would pass every
    // assertion below without rendering anything.
    expect(rows.length).toBeGreaterThan(0);
  });

  it.each(DIVER_LOCALES)("resolves every code to a sentence in %s", (locale) => {
    for (const { code, silent, render } of rows) {
      const label = render(locale);
      if (silent) {
        expect(label, code).toBeNull();
        continue;
      }
      expect(label, code).not.toBeNull();
      expect(label?.trim(), code).not.toBe("");
      // A key no bundle holds renders as the dotted key itself. In this suite
      // it never gets that far — `translatorOnError` rethrows the
      // MISSING_MESSAGE first, which is the louder answer and the one a dev
      // server and an e2e run give too. The assertion stays because that
      // rethrow is one `isProduction()` away from being swallowed, and this is
      // what would keep a dotted key from passing as a sentence if it were.
      expect(label, code).not.toMatch(BARE_KEY);
      // A placeholder no resolver filled would survive to the screen — in
      // production, where `translatorOnError` swallows rather than throws.
      expect(label, code).not.toMatch(/[{}]/);
      // And a label that is its own domain code is a word nobody wrote — held
      // only for a compound code, because a single lowercase word genuinely is
      // the copy in three places here ("pending", "parent", "never" all sit at
      // the tail of a staff sentence). Nothing in either bundle is snake_case,
      // so a code with an underscore on screen is unambiguous.
      if (code.includes("_")) expect(label, code).not.toBe(code);
    }
  });

  it.each(OTHER_LOCALES)("speaks %s rather than falling back to the English", (locale) => {
    for (const { code, silent, render } of rows) {
      if (silent) continue;
      const reason = SAME_IN_BOTH_LOCALES.get(`${map}.${code}`);
      const translated = render(locale);
      const english = render(DEFAULT_DIVER_LOCALE);
      if (reason === undefined) {
        expect(translated, `${code} reads as English in ${locale}`).not.toBe(english);
      } else {
        // Allowlisted, and held to it: see SAME_IN_BOTH_LOCALES.
        expect(translated, `${code} — ${reason}`).toBe(english);
      }
    }
  });
});

/**
 * **The half a guard is good at.**
 *
 * A table proves what is in it. This finds every `Record<…MessageKey…>` in the
 * copy directory and feature labels, and requires the table to hold exactly those maps, so a map added
 * tomorrow fails here rather than joining the twenty-four that had no proof
 * for months. It is a text scan for the same reason
 * `scripts/check-intl-providers.mjs` is: the maps it looks for are private to their
 * modules and there is nothing to import.
 */
const I18N_DIR = path.join(process.cwd(), "src/i18n");

describe("the directory's message-key maps", () => {
  it("accounts for every one of them, and holds the table to exactly them", async () => {
    const accounted = new Set(CASES.map((entry) => `${entry.module} ${entry.map}`));
    const found: string[] = [];
    const unaccounted: string[] = [];
    for (const [module, rawSource] of await labelModuleSources(process.cwd())) {
      const source = stripComments(rawSource);
      for (const map of messageKeyMaps(source)) {
        found.push(`${module} ${map}`);
        if (!accounted.has(`${module} ${map}`)) unaccounted.push(`${module} ${map}`);
      }
    }

    expect(unaccounted).toEqual([]);
    // The other direction, which is what a deferral list used to hide: with
    // every map in the table the two sets are equal, so a row whose map was
    // renamed or deleted fails here rather than sitting on as a row that
    // renders something nothing reads. It also means a scan that found nothing
    // cannot read as clean.
    expect([...accounted].sort()).toEqual([...found].sort());
  });

  it("finds the maps it claims to, so a broken scan can't read as clean", async () => {
    // Guards the guard. `READINESS_BLOCKER_KEYS` is private and
    // `THREAD_STEP_STATE_KEYS` is the nested-generic case, so between them they
    // fail if either half of the scan stops working.
    const readiness = stripComments(
      await readFile(path.join(I18N_DIR, "readiness-labels.ts"), "utf8"),
    );
    const thread = stripComments(await readFile(path.join(I18N_DIR, "thread-labels.ts"), "utf8"));

    expect(messageKeyMaps(readiness)).toContain("READINESS_BLOCKER_KEYS");
    expect(messageKeyMaps(thread)).toContain("THREAD_STEP_STATE_KEYS");
    expect(messageKeyMaps("const TONES: Record<Status, BadgeTone> = {};")).toEqual([]);
  });
});
