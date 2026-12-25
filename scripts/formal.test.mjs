import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { promising, RULES, readResult, verdict, withoutRule, withThreeWorkers } from "./formal.mjs";

const config = readFileSync("formal/seat-sales/SeatSales.cfg", "utf8");
const passed =
  "Model checking completed. No error has been found.\n9 states generated, 5 distinct states found, 0 states left on queue.";

describe("pnpm formal", () => {
  it("turns off one named rule at a time, for every rule the model has", () => {
    const inModel = [...config.matchAll(/(\w+) = TRUE/g)].map(([, rule]) => rule);
    expect(Object.keys(RULES).sort()).toEqual(inModel.sort());
    for (const rule of inModel) {
      const broken = withoutRule(config, rule);
      expect(broken).toContain(`${rule} = FALSE`);
      expect(broken.match(/= FALSE/g)).toHaveLength(1);
    }
  });

  it("expects only promises the model checks", () => {
    for (const promise of Object.values(RULES).flat())
      expect(config).toMatch(new RegExp(`^  ${promise}$`, "m"));
  });

  it("asks for one promise at a time", () => {
    const alone = promising(config, "NeverOversold");
    expect(alone).toMatch(/INVARIANT NeverOversold\n$/);
    expect(alone).toContain("SYMMETRY Symmetry");
    expect(alone).not.toContain("TypeOK");
  });

  it("refuses to run a config it could not change", () => {
    expect(() => withoutRule(config, "NoSuchRule")).toThrow("no single");
    expect(withThreeWorkers(config)).toContain("{w1, w2, w3}");
  });

  it("passes the real model only when TLC finished and broke nothing", () => {
    const run = { name: "real", expected: null };
    expect(verdict(run, readResult(passed))).toMatchObject({ ok: true });
    expect(verdict(run, readResult("Invariant NeverOversold is violated."))).toMatchObject({
      ok: false,
    });
    expect(verdict(run, readResult("java.lang.OutOfMemoryError"))).toMatchObject({ ok: false });
  });

  it("passes a broken model only when the named promise broke", () => {
    const run = { name: "broken", expected: "NeverOversold" };
    expect(verdict(run, readResult("Invariant NeverOversold is violated."))).toMatchObject({
      ok: true,
    });
    expect(verdict(run, readResult("Invariant TypeOK is violated."))).toMatchObject({ ok: false });
    expect(verdict(run, readResult(passed))).toMatchObject({ ok: false });
  });
});
