import { describe, expect, it } from "vitest";
import { PROPER_NAMES } from "../src/i18n/proper-names.ts";
import {
  compareValues,
  DELIBERATELY_IDENTICAL,
  identicalValueFailures,
  locateKey,
  nothingToTranslate,
  unusedNameFailures,
} from "./check-locale.mjs";

/**
 * Rule 3 — "translated means translated" — is the half of this guard that can
 * be wrong quietly, because its floor is a number and a number nobody can
 * reproduce is worse than no number. So the counting rule is pinned here (what
 * counts, what is skipped, and that a missing key is rule 2's failure rather
 * than an identical value), and so is the gate: any undeclared identical value
 * fails on its own file's line.
 */

const DIVER = { file: "diver.json", minimumKeys: 40 };
const STAFF = { dir: "staff", minimumKeys: 1 };

describe("where a merged key lives", () => {
  it("keeps a single-file bundle's key as it is", () => {
    expect(locateKey(DIVER, "common.units.meters")).toEqual({
      file: "diver.json",
      path: "common.units.meters",
    });
  });

  it("splits the staff namespace back off, because the namespace is the filename", () => {
    expect(locateKey(STAFF, "shared.compass.n")).toEqual({
      file: "staff/shared.json",
      path: "compass.n",
    });
  });

  it("splits a content section back off the same way, so marketing keys name their own file", () => {
    expect(locateKey({ dir: "content", minimumKeys: 1 }, "marketing.setUp.no")).toEqual({
      file: "content/marketing.json",
      path: "setUp.no",
    });
  });

  it("handles a namespace whose whole bundle is one key", () => {
    expect(locateKey(STAFF, "whatsapp")).toEqual({ file: "staff/whatsapp.json", path: "whatsapp" });
  });
});

describe("counting identical values", () => {
  const declared = new Map([["diver.json brand.name", "brand name"]]);

  it("counts a byte-identical string, per bundle file", () => {
    const { identical } = compareValues(
      DIVER,
      { a: "Boarded", b: "Nitrox" },
      { a: "A bordo", b: "Nitrox" },
      declared,
    );
    expect([...identical.entries()]).toEqual([["diver.json", ["b"]]]);
  });

  it("does not count a key the other locale is missing — that is rule 2's failure", () => {
    // Counting it would make the floor unreproducible and would say "English in
    // the Spanish bundle" about a key that simply is not there yet.
    const { identical } = compareValues(DIVER, { a: "Boarded" }, {}, declared);
    expect(identical.size).toBe(0);
  });

  it("skips a non-string leaf on either side", () => {
    const { identical } = compareValues(DIVER, { a: 3, b: "x" }, { a: 3, b: 4 }, declared);
    expect(identical.size).toBe(0);
  });

  it("leaves a declared key out of the count", () => {
    const { identical, stale } = compareValues(
      DIVER,
      { "brand.name": "Dive Club" },
      { "brand.name": "Dive Club" },
      declared,
    );
    expect(identical.size).toBe(0);
    expect(stale).toEqual([]);
  });

  it("fails a declared key that is no longer identical, so the list cannot rot", () => {
    const { stale } = compareValues(
      DIVER,
      { "brand.name": "Dive Club" },
      { "brand.name": "Club de Buceo" },
      declared,
    );
    expect(stale).toHaveLength(1);
    expect(stale[0]).toContain("declared identical (brand name)");
    expect(stale[0]).toContain("delete the entry");
  });

  it("addresses a staff declaration by its own file, not by the directory", () => {
    const { identical } = compareValues(
      STAFF,
      { "shared.compass.n": "N", "gear.itemKinds.dpv": "Scooter" },
      { "shared.compass.n": "N", "gear.itemKinds.dpv": "Scooter" },
      new Map([["staff/shared.json compass.n", "same letter on both compasses"]]),
    );
    expect([...identical.entries()]).toEqual([["staff/gear.json", ["itemKinds.dpv"]]]);
  });
});

describe("a proper name", () => {
  const none = new Map();
  const names = new Set(["Garmin", "PADI"]);

  it("passes in any bundle file when the whole value is the name", () => {
    const { identical, usedNames } = compareValues(
      STAFF,
      { "computerDives.providers.garmin": "Garmin", "settings.brand": "PADI" },
      { "computerDives.providers.garmin": "Garmin", "settings.brand": "PADI" },
      none,
      names,
    );
    expect(identical.size).toBe(0);
    expect([...usedNames].sort()).toEqual(["Garmin", "PADI"]);
  });

  it("does not pass a value that merely contains the name", () => {
    const { identical } = compareValues(
      DIVER,
      { a: "Garmin dive computer" },
      { a: "Garmin dive computer" },
      none,
      names,
    );
    expect([...identical.entries()]).toEqual([["diver.json", ["a"]]]);
  });

  it("still fails an unlisted identical value", () => {
    const { identical } = compareValues(DIVER, { a: "Reef" }, { a: "Reef" }, none, names);
    expect([...identical.entries()]).toEqual([["diver.json", ["a"]]]);
  });

  it("does not exempt a translated value", () => {
    const { identical, usedNames } = compareValues(
      DIVER,
      { a: "Garmin" },
      { a: "Garmina" },
      none,
      names,
    );
    expect(identical.size).toBe(0);
    expect(usedNames.size).toBe(0);
  });

  it("refuses a per-key entry the names already cover", () => {
    const { stale } = compareValues(
      DIVER,
      { a: "Garmin" },
      { a: "Garmin" },
      new Map([["diver.json a", "brand"]]),
      names,
    );
    expect(stale).toHaveLength(1);
    expect(stale[0]).toContain("is a proper name now");
  });

  it("refuses a name no bundle value equals", () => {
    const failures = unusedNameFailures(new Set(["Garmin"]), names);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('"PADI"');
    expect(unusedNameFailures(new Set(["Garmin", "PADI"]), names)).toEqual([]);
  });

  it("lists every name trimmed, so a whole-value match can find it", () => {
    for (const name of PROPER_NAMES) expect(name, name).toBe(name.trim());
  });
});

describe("an identical value", () => {
  it("fails on its own file's line, with the declaration escape hatch named", () => {
    const failures = identicalValueFailures(new Map([["es-ES/staff/gear.json", 1]]));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("es-ES/staff/gear.json: 1 es-ES value identical");
    expect(failures[0]).toContain("DELIBERATELY_IDENTICAL");
    expect(failures[0]).toContain("proper-names.ts");
  });

  it("is silent when every bundle file is translated or declared", () => {
    expect(identicalValueFailures(new Map())).toEqual([]);
  });
});

describe("the declared list", () => {
  it("gives every entry a reason", () => {
    for (const [address, reason] of DELIBERATELY_IDENTICAL) {
      expect(reason.trim(), address).not.toBe("");
    }
  });

  it("addresses every entry as a bundle file plus a key inside it", () => {
    for (const address of DELIBERATELY_IDENTICAL.keys()) {
      const [file, key, ...rest] = address.split(" ");
      expect(rest, address).toEqual([]);
      expect(file, address).toMatch(/^(diver\.json|(content|staff)\/[A-Za-z]+\.json)$/);
      expect(key, address).toMatch(/^[A-Za-z][\w]*(\.[\w]+)*$/);
    }
  });

  it("holds the certification ladder per key, never as names, with `rescue` out of it", () => {
    for (const word of [
      "Open Water",
      "Advanced Open Water",
      "Divemaster",
      "Opera",
      "Safari",
      "Windows",
    ]) {
      expect(PROPER_NAMES.has(word), word).toBe(false);
    }
    expect(DELIBERATELY_IDENTICAL.has("diver.json course.certificationLevels.open_water")).toBe(
      true,
    );
    expect([...DELIBERATELY_IDENTICAL.keys()].join("\n")).not.toContain(
      "certificationLevels.rescue",
    );
  });
});

/**
 * The one structural exemption (issue #1797), which is the judgement in this
 * guard that could quietly become a blanket one. It has to clear a value with
 * no word in it and hold on to every value that has one — including the two
 * shapes that look like templates and are not: a unit beside a placeholder, and
 * a plural whose branches are English prose.
 */
describe("a value with nothing in it to translate", () => {
  it.each([
    "{date} · {trip}",
    "{tripTitle}",
    "“{words}”",
    "{count, number}",
    "{from} – {until}",
    "#",
    "—",
    "…",
    "<diver>{diverName}</diver> · <trip>{tripTitle}</trip> · {date}",
  ])("clears %j", (value) => {
    expect(nothingToTranslate(value)).toBe(true);
  });

  it.each([
    // A unit or a word beside a placeholder is still a word.
    "{value} ft",
    "Re: {subject}",
    "{agency} · Nitrox",
    "Stripe: {id}",
    // Plain prose, with no template about it at all.
    "Walk-in",
    // The shape that would make this exemption dangerous: the branches of a
    // plural are real sentences, and they sit inside braces.
    "{count, plural, one {# diver is waiting} other {# divers are waiting}}",
    // And the same trap one level down, where the sub-message is the only
    // English left.
    "{count, plural, other {# aboard}}",
  ])("keeps %j in the count", (value) => {
    expect(nothingToTranslate(value)).toBe(false);
  });

  it("keeps the words between rich-text tags, dropping only the tag names", () => {
    expect(nothingToTranslate("<b>Sold out</b>")).toBe(false);
  });

  /**
   * The reason this reads the gaps between the markup instead of deleting the
   * markup and reading what is left (CodeQL alert 47 on PR #1809). Stripping
   * `<diver>` out of `<<diver>diver>` reassembles a tag that was never there
   * and answers "nothing to translate" about a value full of letters. Nothing
   * here was ever sanitizing anything, but the mistake is one line away, and
   * this is the line that would have made it.
   */
  it("does not let a nested tag reassemble into one it would have dropped", () => {
    expect(nothingToTranslate("<<diver>diver>")).toBe(false);
  });
});
