import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { censusNearMisses, censusOf, clusterKey, settledEntryFor } from "./census.mjs";
import { familyOf, signatureOf } from "./signatures.mjs";
import { BASE, page } from "./snapshot.fixtures.mjs";

describe("signatures", () => {
  it("drops the classes that only place a component, so one component reads as one", () => {
    const a = { ...BASE, i: 0, p: -1, tag: "a", cls: "inline-flex min-h-11 px-4 mt-2 w-full" };
    const b = { ...BASE, i: 1, p: -1, tag: "a", cls: "px-4 inline-flex min-h-11 sm:mt-6 flex-1" };
    expect(signatureOf(a)).toBe(signatureOf(b));
    expect(signatureOf(a)).toBe("a.inline-flex min-h-11 px-4");
  });

  it("keeps the classes that draw it", () => {
    const a = { ...BASE, i: 0, p: -1, cls: "px-4" };
    const b = { ...BASE, i: 1, p: -1, cls: "px-5" };
    expect(signatureOf(a)).not.toBe(signatureOf(b));
  });

  it("puts two tones of one badge in one census family", () => {
    const neutral = {
      ...BASE,
      i: 0,
      p: -1,
      tag: "span",
      cls: "rounded-full px-2 text-xs bg-surface-sunken text-muted border border-border",
    };
    const danger = {
      ...BASE,
      i: 1,
      p: -1,
      tag: "span",
      cls: "rounded-full px-2 text-xs bg-danger-tint text-danger",
    };
    expect(familyOf(neutral)).toBe("span.border px-2 rounded-full text-xs");
    expect(
      familyOf({ ...BASE, i: 2, p: -1, tag: "span", cls: "border-t text-sm bg-surface-sunken" }),
    ).toBe("span.border-t text-sm");
    expect(familyOf(danger)).toBe("span.px-2 rounded-full text-xs");
  });

  it("fingerprints an unclassed box by what it draws", () => {
    const a = { ...BASE, i: 0, p: -1, pad: [4, 8, 4, 8] };
    const b = { ...BASE, i: 1, p: -1, pad: [4, 8, 4, 8] };
    expect(signatureOf(a)).toBe(signatureOf(b));
    expect(signatureOf(a)).toMatch(/^div\{/);
  });
});

describe("clusters, the settled list and the census", () => {
  const flag = {
    check: "nested-corners",
    sig: "span.pill",
    csig: "nav.track",
    cls: "pill rounded-lg",
    label: "",
  };

  it("keys one shared component's flaw as one cluster", () => {
    expect(clusterKey(flag)).toBe(clusterKey({ ...flag, label: "other" }));
    expect(clusterKey(flag)).not.toBe(clusterKey({ ...flag, csig: "div.card" }));
  });

  it("matches a settled entry by signature or by classes, and never by check alone", () => {
    const settled = [
      { check: "nested-corners", classes: ["pill"], reason: "why", pointer: "x.tsx:1" },
      { check: "off-centre", reason: "too broad", pointer: "y" },
    ];
    expect(settledEntryFor(flag, settled)?.pointer).toBe("x.tsx:1");
    expect(settledEntryFor({ ...flag, check: "off-centre" }, settled)).toBeNull();
    expect(settledEntryFor({ ...flag, cls: "other" }, settled)).toBeNull();
  });

  it("leaves a contextual settlement open when its capture evidence is absent", () => {
    const settled = [
      {
        check: "nested-corners",
        signature: "span.pill",
        captures: ["settings-cert-checks"],
        context: "cert-check-step-icons",
      },
    ];
    expect(settledEntryFor(flag, settled)).toBeNull();
    expect(settledEntryFor(flag, settled, { capture: "settings-cert-checks" })).toBeNull();
  });

  it("settles the flags the audit found right by design, and nothing beside them", () => {
    // scripts/pixel-probe-settled.json itself, against flags as the probe
    // raised them in the 36-group audit. Each settled entry points at a code
    // comment and has a row in docs/design/settled-questions.md.
    const settled = JSON.parse(
      fs.readFileSync(new URL("../pixel-probe-settled.json", import.meta.url), "utf8"),
    ).settled;
    const chrome =
      "header.backdrop-blur-xl bg-background border-b border-border h-(--chrome-h) print:hidden sticky supports-[backdrop-filter]:bg-background/85";
    const ledgerRow =
      "li.border-border border-t flex gap-3 items-center last:border-b min-h-13 px-2 relative";
    const packageRadio = {
      check: "focus-invisible",
      sig: "input[radio].focus-visible:outline-none size-4",
      csig: "div.bg-surface border border-border flex gap-2 has-[input:checked]:bg-primary-tint has-[input:checked]:border-primary has-[input:checked]:font-semibold has-[input:focus-visible]:focus-ring items-center min-h-11 not-has-[input:checked]:hover:bg-surface-sunken pe-4 rounded-lg text-base transition-colors",
      cls: "size-4 shrink-0 focus-visible:outline-none",
      label: "",
    };
    const right = [
      {
        check: "text-spill",
        sig: "span{block;p0,0,0,0;b0,0,0,0;r0,0,0,0;f10/400;}",
        csig: "div.min-h-0 outline-none water-band",
        cls: "",
        label: "Jan",
      },
      { check: "truncated", sig: "span.truncate", csig: chrome, cls: "truncate", label: "Harbour" },
      {
        check: "truncated",
        sig: "span.block font-semibold group-open/about:hidden leading-snug truncate",
        csig: "summary.flex",
        cls: "block truncate font-semibold leading-snug group-open/about:hidden",
        label: "Spiegel Grove · Mantis II · Ke",
      },
      {
        check: "truncated",
        sig: "p.font-mono text-muted text-xs truncate",
        csig: ledgerRow,
        cls: "mt-1 max-w-full truncate font-mono text-xs text-muted",
        label: "https://e2e.diveday.example/s/",
      },
      packageRadio,
    ];
    const register = fs.readFileSync(
      new URL("../../docs/design/settled-questions.md", import.meta.url),
      "utf8",
    );
    for (const found of right) {
      const entry = settledEntryFor(found, settled);
      expect(entry, `${found.check} ${found.sig}`).not.toBeNull();
      const file = entry.pointer.split(",")[0];
      expect(fs.existsSync(new URL(`../../${file}`, import.meta.url)), file).toBe(true);
      expect(register).toContain(`\`${file}\``);
    }
    // The same classes somewhere else are still findings.
    const elsewhere = [
      { check: "truncated", sig: "span.truncate", csig: "li.row", cls: "truncate", label: "" },
      { ...right[3], csig: "li.other" },
      { ...right[0], check: "hard-clip" },
      { ...packageRadio, csig: "label.unringed-row" },
      {
        ...packageRadio,
        csig: packageRadio.csig.replace(" has-[input:focus-visible]:focus-ring", ""),
      },
      { ...packageRadio, sig: "input[checkbox].focus-visible:outline-none size-4" },
      { ...packageRadio, cls: "size-4 focus-visible:outline-none" },
    ];
    for (const found of elsewhere) expect(settledEntryFor(found, settled)).toBeNull();
  });

  it("finds one family at 22 and 24px, and leaves a deliberate size step alone", () => {
    const badge = (i, cls, h) => [
      i,
      -1,
      { tag: "span", cls, bg: true, x: 0, y: i * 40, w: 60, h, text: [[4, i * 40 + 2, 50, 18]] },
    ];
    const census = censusOf(
      page([
        badge(0, "rounded-full px-2 text-xs bg-danger-tint", 22),
        badge(1, "rounded-full px-2 text-xs bg-success-tint", 22),
        badge(2, "rounded-full px-2 text-xs bg-surface text-muted", 24),
      ]),
    );
    const misses = censusNearMisses(census);
    expect(misses.some((miss) => miss.metric === "h" && miss.values.join() === "22,24")).toBe(true);
    const steps = censusNearMisses(
      censusOf(
        page([badge(0, "rounded-full px-2 bg-a", 44), badge(1, "rounded-full px-2 bg-b", 56)]),
      ),
    );
    expect(steps.filter((miss) => miss.metric === "h")).toEqual([]);
  });
});
