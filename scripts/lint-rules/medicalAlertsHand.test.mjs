import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const SHEET = "src/app/shop/[shopSlug]/trips/[id]/_components/MedicalAlertsPacketSheet.tsx";
const DAY = "src/app/shop/[shopSlug]/print/page-body.tsx";
const FILE = "src/app/shop/[shopSlug]/trips/[id]/print/page.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "medicalAlertsHand");

describe("medicalAlertsHand", () => {
  it.each([
    ["the read's words", "export const p = (read) => ({ printedMedicalAlerts: read.printed });"],
    ["a bound copy", "export const p = (printed) => ({ printedMedicalAlerts: printed });"],
    [
      "a renamed copy",
      "export const p = (printedAlerts) => ({ printedMedicalAlerts: printedAlerts });",
    ],
    [
      "a call's props",
      "export const p = (read) => readTripPacket({ ...read.props, printedMedicalAlerts: read.printed });",
    ],
  ])("refuses %s handed outside the sheet", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each([
    ["a type", "export type P = { printedMedicalAlerts?: PrintedMedicalAlerts };"],
    [
      "a shorthand pass-through",
      "export const p = (printedMedicalAlerts) => ({ printedMedicalAlerts });",
    ],
    ["a read of the prop", "export const t = (c, id) => c.printedMedicalAlerts?.texts.get(id);"],
    ["another source", "export const p = (x) => ({ printedMedicalAlerts: x.alerts });"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    ["a pass-through", "export const p = (printedMedicalAlerts) => ({ printedMedicalAlerts });"],
    ["a read", "export const t = (c) => c.printedMedicalAlerts;"],
    ["a key", 'export const k = "printedMedicalAlerts";'],
  ])("refuses %s on the day's paper", (_name, body) => {
    expect(lint(body, DAY).length).toBeGreaterThan(0);
    expect(lint(body)).toEqual([]);
  });

  it("leaves tests alone and covers every source file", () => {
    const body = "export const p = (read) => ({ printedMedicalAlerts: read.printed });";
    expect(lint(body, "src/app/shop/[shopSlug]/print/page-body.test.tsx")).toEqual([]);
    expect(lint(body, "src/features/trips/packet.ts")).toHaveLength(1);
  });

  it("still needs the listing for the sheet", () => {
    const real = readFileSync(new URL(`../../${SHEET}`, import.meta.url), "utf8");
    expect(lint(real, SHEET)).toEqual([]);
    expect(lint(real).length).toBeGreaterThan(0);
  });

  it("runs without erroring on the real day's paper", () => {
    const real = readFileSync(new URL(`../../${DAY}`, import.meta.url), "utf8");
    const { errored } = lintFixtures({ [DAY]: real });
    expect(errored).toEqual([]);
    expect(lint(real, DAY)).toEqual([]);
  });
});
