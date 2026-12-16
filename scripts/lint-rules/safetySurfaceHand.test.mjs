import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const MANIFEST = "src/app/shop/[shopSlug]/trips/[id]/manifest/_components/RollCall.tsx";
const lint = (body, file = MANIFEST) => refusals({ [file]: `${body}\n` }, "safetySurfaceHand");
const DRAWING = 'import { SiteMark } from "@/components/illustration/SiteMark";';

describe("safetySurfaceHand", () => {
  it.each([
    ["a manifest", MANIFEST],
    ["the offline manifest under components", "src/components/OfflineManifest.tsx"],
    ["a cert check", "src/app/shop/[shopSlug]/divers/[personId]/CertCard.tsx"],
    ["a waiver", "src/app/(token)/waivers/[token]/page.tsx"],
    ["an order", "src/app/shop/[shopSlug]/orders/new/page.tsx"],
    ["a refund", "src/components/RefundSheet.tsx"],
    ["a checkout", "src/app/s/[shopSlug]/checkout/page.tsx"],
  ])("refuses a drawing on %s", (_name, file) => {
    expect(lint(DRAWING, file)).toHaveLength(1);
  });

  it("refuses a drawing loaded at run time", () => {
    expect(
      lint('export const load = () => import("@/components/illustration/SiteMark");'),
    ).toHaveLength(1);
  });

  it.each([
    ["a fill", 'export const C = () => <p className="bg-accent p-2">Late</p>;'],
    ["a shade of the ink", 'export const C = () => <p className="text-accent-strong">Late</p>;'],
    ["a variant", 'export const C = () => <p className="hover:border-accent">Late</p>;'],
    ["the variable", 'export const style = { color: "var(--accent)" };'],
    ["a template", "export const c = (x) => `${x} ring-accent`;"],
  ])("refuses coral as %s on a safety surface", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each([
    [
      "a checkbox's accent colour",
      'export const C = () => <input type="checkbox" className="accent-primary" />;',
    ],
    [
      "the current colour",
      'export const C = () => <input type="radio" className="accent-current" />;',
    ],
    ["a status tone", 'export const C = () => <p className="text-danger">Late</p>;'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves surfaces that are not safety or payment, the illustration folder and tests alone", () => {
    const coral = 'export const C = () => <p className="bg-accent">Hi</p>;';
    expect(lint(DRAWING, "src/app/(token)/ready/[token]/page.tsx")).toEqual([]);
    expect(lint(coral, "src/app/(marketing)/page.tsx")).toEqual([]);
    expect(lint(DRAWING, "src/components/illustration/OrderMark.tsx")).toEqual([]);
    expect(lint(DRAWING, "src/app/shop/[shopSlug]/trips/[id]/manifest/page.test.tsx")).toEqual([]);
    expect(lint(DRAWING, "src/features/boarding/manifest.ts")).toEqual([]);
  });
});
