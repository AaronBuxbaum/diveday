import { describe, expect, it } from "vitest";
import { logbookProvider, requireLogbookDataContract } from "./registry";

describe("documented partner adapter boundary", () => {
  it.each(["garmin", "suunto"] as const)(
    "keeps %s beta and refuses undocumented data import",
    (provider) => {
      expect(logbookProvider(provider).id).toBe(provider);
      expect(() => requireLogbookDataContract(provider)).toThrow("documentation_required");
    },
  );
  it.each(["__proto__", "constructor", "https://example.com", "GARMIN", "", null, undefined, {}])(
    "refuses an untrusted provider: %j",
    (provider) => {
      expect(() => logbookProvider(provider)).toThrow("invalid_input");
    },
  );
});
