// source-read-ok: there when the rule was set
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { routeSource } from "@/test/route-source";

const SOURCE = routeSource(import.meta.dirname, "MedicalAlertsPacketSheet.tsx");
const SRC = path.resolve(import.meta.dirname, "../../../../../..");

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const full = path.join(directory, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : [];
  });
}

describe("the print with medical alerts", () => {
  it("keeps the alert's words off the screen: this packet's sheets reach paper only (security review, note 1)", () => {
    const css = readFileSync(path.join(SRC, "app/globals.css"), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      "",
    );
    // A sheet is one face: its rows are on screen as on paper,
    // so this packet keeps its sheets off the screen altogether.
    expect(css).not.toContain("[data-print-only]");
    expect(SOURCE).toContain("printOnly={");
    const document = readFileSync(
      path.join(SRC, "app/shop/[shopSlug]/print/_components/SheetDocument.tsx"),
      "utf8",
    );
    expect(document).toContain('data-paper-print-only={printOnly ? "" : undefined}');
    // Unlayered and !important: Tailwind's `hidden` sits in a cascade layer
    // and lost to the frame's own unlayered `display: flex` (security review
    // of #3724, H1).
    expect(css).toMatch(
      /@media screen\s*\{\s*\.paper-sheet-frame\[data-paper-print-only\]\s*\{\s*display:\s*none !important;/,
    );
    // The day packet shows its sheets.
    for (const packet of ["app/shop/[shopSlug]/print/page-body.tsx"]) {
      expect(readFileSync(path.join(SRC, packet), "utf8")).not.toContain("printOnly");
    }
  });

  it("is the only caller that hands the packet the words", () => {
    const handing = sourceFiles(SRC).filter((file) => {
      const text = readFileSync(file, "utf8");
      return /printedMedicalAlerts:\s*(read\.)?printed/.test(text);
    });
    expect(handing.map((file) => path.relative(SRC, file)).sort()).toEqual([
      "app/shop/[shopSlug]/trips/[id]/_components/MedicalAlertsPacketSheet.tsx",
    ]);
    // The day's paper never passes any.
    for (const other of ["app/shop/[shopSlug]/print/page-body.tsx"]) {
      expect(readFileSync(path.join(SRC, other), "utf8")).not.toContain("printedMedicalAlerts");
    }
  });
});
