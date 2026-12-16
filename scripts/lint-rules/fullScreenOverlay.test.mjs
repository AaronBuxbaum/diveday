import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/shop/[shopSlug]/schedule/_components/Picker.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "fullScreenOverlay");

describe("fullScreenOverlay", () => {
  it.each([
    ["a JSX class", 'export const S = () => <div className="fixed inset-0 z-40 bg-ink/40" />;'],
    ["a string", 'export const SCRIM = "fixed inset-0 bg-ink/40";'],
    ["a template", "export const scrim = (z) => `fixed inset-0 ${z}`;"],
  ])("refuses a scrim spelled in %s", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each([
    ["a fixed toast", 'export const T = () => <div className="fixed inset-x-0 bottom-4" />;'],
    ["an absolute fill", 'export const F = () => <div className="absolute inset-0" />;'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the layer module, components outside app and components, and tests alone", () => {
    const body = 'export const S = () => <div className="fixed inset-0" />;';
    expect(lint(body, "src/components/ui/layer.tsx")).toEqual([]);
    expect(lint(body, "src/features/x/Panel.tsx")).toEqual([]);
    expect(lint(body, "src/components/Panel.test.tsx")).toEqual([]);
    expect(lint(body, "src/components/Panel.tsx")).toHaveLength(1);
  });
});
