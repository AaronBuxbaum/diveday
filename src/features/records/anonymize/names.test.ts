import { beforeEach, describe, expect, it, vi } from "vitest";

const log = vi.hoisted(() => vi.fn());
vi.mock("@/lib/platform/log", () => ({ log }));

import {
  buddyMemberNameMatch,
  erasablePhoneDigits,
  logFuzzyMatch,
  MIN_NAME_MATCH_CHARS,
  wholeWordPattern,
} from "./names";

describe("the handles an erased diver is matched by", () => {
  it("refuses a name too short to match safely and takes one just long enough", () => {
    expect(MIN_NAME_MATCH_CHARS).toBe(3);
    expect(wholeWordPattern("Al")).toBeUndefined();
    expect(wholeWordPattern("  Jo ")).toBeUndefined();
    expect(wholeWordPattern("Ann")).toBe("\\yAnn\\y");
  });

  it("matches whole words only, with any run of spaces standing for any whitespace", () => {
    expect(wholeWordPattern("Dana Lee")).toBe("\\yDana\\s+Lee\\y");
  });

  it("escapes pattern characters so a name can never act as a pattern", () => {
    expect(wholeWordPattern("A.B (Co)")).toBe("\\yA\\.B\\s+\\(Co\\)");
    expect(wholeWordPattern(" (Ann) Co ")).toBe("\\(Ann\\)\\s+Co\\y");
  });

  it("reads a name given family-name first as the same person", () => {
    expect(buddyMemberNameMatch("Dana Lee")).toBe("\\yDana\\s+Lee\\y|\\yLee,?\\s+Dana\\y");
    expect(buddyMemberNameMatch("Mary Ann Lee")).toBe(
      "\\yMary\\s+Ann\\s+Lee\\y|\\yLee,?\\s+Mary\\s+Ann\\y",
    );
    expect(buddyMemberNameMatch("Madonna")).toBe("\\yMadonna\\y");
    expect(buddyMemberNameMatch("Al")).toBeUndefined();
    expect(buddyMemberNameMatch("Jo (Al)")).toBe("\\yJo\\s+\\(Al\\)|\\yAl,?\\s+Jo\\y");
  });
});

describe("the digits of a phone number that can be erased", () => {
  it("keeps the digits of a number long enough to be one", () => {
    expect(erasablePhoneDigits("+1 (305) 555-0142")).toBe("13055550142");
    expect(erasablePhoneDigits("555-0142")).toBe("5550142");
  });

  it("returns nothing for a missing or too-short number", () => {
    expect(erasablePhoneDigits(null)).toBeNull();
    expect(erasablePhoneDigits("12 34 56")).toBeNull();
  });
});

describe("the log line for a fuzzy match", () => {
  beforeEach(() => log.mockClear());

  it("says nothing when nothing matched", () => {
    logFuzzyMatch({ shopId: "s", personId: "p" }, "name", 0);
    expect(log).not.toHaveBeenCalled();
  });

  it("records which predicate matched how many rows, without the name", () => {
    logFuzzyMatch({ shopId: "s", personId: "p" }, "name", 2);
    expect(log).toHaveBeenCalledWith("anonymize.fuzzy_match", "info", {
      shopId: "s",
      personId: "p",
      predicate: "name",
      matched: 2,
    });
  });
});
