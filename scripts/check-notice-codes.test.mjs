// biome-ignore-all lint/suspicious/noTemplateCurlyInString: every string here is a
// source-code fixture, and the `${…}` in it is the interpolation the rule under test
// must decline to read a literal code out of. Making them real template literals would
// substitute the very thing being asserted about.

import { describe, expect, it } from "vitest";

import {
  findNoticeCodes,
  findNoticeCodeViolations,
  findNoticeMapKeys,
} from "./check-notice-codes.mjs";

const codes = (source) => findNoticeCodes(source).map((found) => found.code);
const refused = (source) => findNoticeCodeViolations(source).map((found) => found.code);

describe("the raw query string", () => {
  it("reads a code written out in a template literal", () => {
    expect(codes("redirect(`${back}?notice=not-ready&bid=1`)")).toEqual(["not-ready"]);
  });

  it("refuses snake_case", () => {
    expect(refused("redirect(`${back}?notice=not_ready`)")).toEqual(["not_ready"]);
    expect(refused("redirect(`${settings}?notice=rental_prices_saved&saved=x`)")).toEqual([
      "rental_prices_saved",
    ]);
  });

  it("refuses a code that shouts", () => {
    expect(refused("?notice=NotAuthorized")).toEqual(["NotAuthorized"]);
  });

  it("skips an interpolated value — `noticeCode` normalises those at the one door", () => {
    expect(codes("redirect(`${back}?notice=${outcome.reason}`)")).toEqual([]);
    expect(codes("`${back}?notice=${saved ? 'a' : 'b'}`")).toEqual([]);
  });

  it("skips the prose and JSX that share the spelling", () => {
    // Each of these is real text from the tree.
    expect(codes("<NoticeBanner notice={pageNotice} />")).toEqual([]);
    expect(codes(" * redirecting back with `?notice=<code>&saved=<section>`")).toEqual([]);
    expect(codes(" * so `?notice=shown|hidden` is enough").slice(0, 1)).toEqual(["shown"]);
    expect(codes('"never walks the prototype for ?notice=%s"')).toEqual([]);
    expect(codes(" * The `?notice=` -> banner plumbing every page repeats")).toEqual([]);
  });
});

describe("the reader side", () => {
  it("refuses a comparison left behind by a rename", () => {
    expect(refused('notice === "walkin_trip_prerequisite"')).toEqual(["walkin_trip_prerequisite"]);
  });

  it("reads the comparison whatever the variable is called", () => {
    expect(codes('const x = notice === "saved" ? 1 : 2;')).toEqual(["saved"]);
    expect(codes('query.notice !== "shift-deleted"')).toEqual(["shift-deleted"]);
    expect(codes('builderNotice === "series-error"')).toEqual(["series-error"]);
  });

  it("leaves comparisons that are not about a notice alone", () => {
    // Every one of these is a real enum comparison in the tree.
    expect(codes('outcome.reason === "not_ready"')).toEqual([]);
    expect(codes('diver.messageStatus === "no_email"')).toEqual([]);
    expect(codes('account?.status !== "active"')).toEqual([]);
  });
});

describe("a notice map's keys", () => {
  const mapKeys = (source) => findNoticeMapKeys(source).map((found) => found.code);

  const gearImportShape = [
    "const NOTICES: Record<string, { tone: NoticeTone; key: StaffMessageKey }> = {",
    '  "import-no_gear_column": { tone: "danger", key: "settings.gearImport.noGearColumn" },',
    '  imported: { tone: "success", key: "settings.gearImport.imported" },',
    "};",
    "export default function Page({ notice }: { notice?: string }) {",
    "  const banner = noticeFromParam(notice, NOTICES);",
    "}",
  ].join("\n");

  it("refuses a snake_case key in a map read through noticeFromParam", () => {
    expect(refused(gearImportShape)).toEqual(["import-no_gear_column"]);
  });

  it("reads every top-level key, quoted or bare, and names its line", () => {
    expect(findNoticeMapKeys(gearImportShape)).toEqual([
      expect.objectContaining({ code: "import-no_gear_column", line: 2 }),
      expect.objectContaining({ code: "imported", line: 3 }),
    ]);
  });

  it("finds a map passed to noticeFromParam whatever its values look like", () => {
    const source = [
      "const RESCUE_NOTICES = {",
      '  sent_again: "ready.rescue.sentAgain",',
      "};",
      "const notice = noticeFromParam(sent, RESCUE_NOTICES);",
    ].join("\n");
    expect(refused(source)).toEqual(["sent_again"]);
  });

  it("finds a notice-typed map by its shape when nothing passes it to noticeFromParam", () => {
    const source = [
      "const DESK_NOTICES = {",
      '  "walkin_saved": { tone: "success", key: "trips.notices.walkinSaved" },',
      "} satisfies Record<string, { tone: NoticeTone; key: StaffMessageKey }>;",
      "const OTHER: Record<string, FormNotice> = {",
      '  crew_saved: { tone: "success", key: "trips.notices.crewSaved", form: "crew" },',
      "};",
    ].join("\n");
    // The `satisfies` form carries its type after the literal, out of the
    // declaration's reach, so only the annotated one is judged by shape.
    expect(refused(source)).toEqual(["crew_saved"]);
  });

  it("leaves a badge map alone, which has the same shape and is keyed by a status", () => {
    const source = [
      "const MESSAGE_BADGE: Record<Status, { tone: BadgeTone; key: StaffMessageKey }> = {",
      '  no_email: { tone: "neutral", key: "blowout.record.messageNoEmail" },',
      "};",
    ].join("\n");
    expect(mapKeys(source)).toEqual([]);
  });

  it("leaves a domain-enum map alone, whatever its keys are spelled", () => {
    const source = [
      "const REASON_LABEL: Record<Reason, StaffMessageKey> = {",
      '  not_checked_in: "today.reasons.notCheckedIn",',
      '  medical_hold: "today.reasons.medicalHold",',
      "};",
    ].join("\n");
    expect(mapKeys(source)).toEqual([]);
  });

  it("skips a spread and a computed key rather than guessing at them", () => {
    const source = [
      "const NOTICES: Record<string, FormNotice> = {",
      "  ...SHARED_NOTICES,",
      '  [dynamicKey]: { tone: "danger", key: "x.y" },',
      '  saved: { tone: "success", key: "x.saved" },',
      "};",
      "noticeFromParam(notice, NOTICES);",
    ].join("\n");
    expect(mapKeys(source)).toEqual(["saved"]);
  });
});
