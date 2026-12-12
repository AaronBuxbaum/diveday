import { describe, expect, it } from "vitest";
import { heldMarkers, proseOnlyRules, unknownHeldMarkers } from "./rule-tables.mjs";

const all = [
  { id: "loading-skeletons", kind: "guard" },
  { id: "softDeleteKey", kind: "lint" },
];

describe("a held marker", () => {
  it("lets a rule name its holders in one short tail, and counts the rule as held", () => {
    const text =
      "- **A new page ships with `loading.tsx`** (held: loading-skeletons).\n- **Delete says Delete** (held: `softDeleteKey`, e2e/print-ink.ts).\n- **Trust the honest case.**\n";
    expect(heldMarkers(text)).toEqual(["loading-skeletons", "softDeleteKey", "e2e/print-ink.ts"]);
    expect(proseOnlyRules(text, all)).toEqual({ rules: 3, proseOnly: 1 });
  });

  it("names a holder that does not exist, so a marker cannot claim what nothing holds", () => {
    const exists = (file) => file === "e2e/print-ink.ts";
    expect(
      unknownHeldMarkers(
        "- x (held: loading-skeletons, e2e/print-ink.ts, page-widths)",
        all,
        exists,
      ),
    ).toEqual(["page-widths"]);
  });
});
