import { describe, expect, it } from "vitest";
import manifest from "../../../extension/manifest.json";
import {
  dryRunPassed,
  extensionFailure,
  extensionPresence,
  MIN_EXTENSION_VERSION,
  parseExtensionDryRun,
  parseExtensionHello,
  parsePadiSession,
  versionAtLeast,
} from "./cert-check-extension";

describe("the extension's version", () => {
  it("compares versions part by part, never as text", () => {
    expect(versionAtLeast("1.7.0", "1.7.0")).toBe(true);
    expect(versionAtLeast("1.10.0", "1.7.0")).toBe(true);
    expect(versionAtLeast("2.0.0", "1.7.0")).toBe(true);
    expect(versionAtLeast("1.4.9", "1.7.0")).toBe(false);
    expect(versionAtLeast("1.9999.9999", "2.0.0")).toBe(false);
    expect(versionAtLeast("1.7.1", "1.7")).toBe(false);
    expect(versionAtLeast("1.5", "1.7.0")).toBe(false);
    expect(versionAtLeast("1.5.0-beta", "1.7.0")).toBe(false);
    expect(versionAtLeast(null, "1.7.0")).toBe(false);
  });

  it("is a copy the app talks to only at or above the minimum, which this copy meets", () => {
    expect(extensionPresence(null)).toEqual({ state: "absent" });
    expect(extensionPresence("1.2.0")).toEqual({ state: "outdated", version: "1.2.0" });
    expect(extensionPresence("<b>9</b>")).toEqual({ state: "outdated", version: "<b>9</b>" });
    expect(extensionPresence(MIN_EXTENSION_VERSION)).toEqual({
      state: "current",
      version: MIN_EXTENSION_VERSION,
    });
    expect(versionAtLeast(manifest.version, MIN_EXTENSION_VERSION)).toBe(true);
  });

  it("rejects a hello that lists an unsafe agency or a bad version", () => {
    expect(parseExtensionHello({ ok: true, version: "1.7.0", agencies: ["<script>"] })).toBeNull();
    expect(parseExtensionHello({ ok: true, version: "x", agencies: [], elearning: [] })).toBeNull();
    const hello = { ok: true, version: "1.7.0", agencies: ["padi"], elearning: [] };
    expect(parseExtensionHello(hello)).toMatchObject({ version: "1.7.0", agencies: ["padi"] });
    expect(parseExtensionHello({ ...hello, ok: "true" })).toBeNull();
    expect(parseExtensionHello({ ...hello, version: 1 })).toBeNull();
  });
});

describe("how many agencies a hello may name", () => {
  it.each([
    [20, true],
    [21, false],
  ])("%i agencies: %s", (count, read) => {
    const agencies = Array(count).fill("padi");
    const hello = parseExtensionHello({ ok: true, version: "1.7.0", agencies, elearning: [] });
    expect(hello !== null).toBe(read);
  });
});

describe("what a failed check carries back", () => {
  const shape = {
    path: "/divechek",
    title: "",
    headings: [],
    boxes: [],
    buttons: ["search"],
    forms: 1,
    frames: 0,
    password: false,
    captcha: true,
  };

  it("keeps a reason it knows and a shape that parses, and drops anything else", async () => {
    expect(await extensionFailure({ reason: "captcha", pageShape: shape })).toEqual({
      ok: false,
      reason: "captcha",
      pageShape: shape,
    });
    expect(
      await extensionFailure({ reason: "page_changed", pageShape: { ...shape, title: "Ada" } }),
    ).toEqual({ ok: false, reason: "page_changed" });
    expect(await extensionFailure({ reason: "Ada Lovelace", pageText: "Ada" })).toEqual({
      ok: false,
      reason: "fill_failed",
    });
  });

  it("reads a dry run as passed only when every box was found, typed and sent", async () => {
    const run = (fields: Record<string, unknown>) =>
      parseExtensionDryRun({
        ok: true,
        filled: true,
        typed: true,
        submitted: true,
        hostAccess: true,
        ...fields,
      });
    expect(dryRunPassed(await run({}))).toBe(true);
    expect(dryRunPassed(await run({ hostAccess: false }))).toBe(false);
    expect(dryRunPassed(await run({ hostAccess: undefined }))).toBe(false);
    expect(dryRunPassed(await run({ typed: false }))).toBe(false);
    expect(dryRunPassed(await run({ submitted: "yes" }))).toBe(false);
    expect(dryRunPassed(await parseExtensionDryRun({ ok: false, reason: "timeout" }))).toBe(false);
    expect(dryRunPassed(await run({ manual: true, submitted: false }))).toBe(true);
    expect(dryRunPassed(await run({ manual: true }))).toBe(false);
    expect(await run({ pageShape: shape })).toMatchObject({ pageShape: shape });
    expect(await run({ pageShape: { ...shape, title: "Ada" } })).not.toHaveProperty("pageShape");
    expect(await run({})).not.toHaveProperty("pageShape");
    expect(await run({ missing: ["name", "<b>", 3] })).toMatchObject({ missing: ["name"] });
    expect(parsePadiSession({ ok: true, padi: "signed_in" })).toBe("signed_in");
    expect(parsePadiSession({ ok: true, padi: "no_access" })).toBe("no_access");
    expect(parsePadiSession({ ok: true, padi: "Ada" })).toBeNull();
  });
});
