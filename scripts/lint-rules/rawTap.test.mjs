import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/boarding/manifest-deck/X.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "rawTap");
const RAW = 'export const X = () => <button type="button" onClick={go}>Go</button>;';

describe("rawTap", () => {
  it.each([
    ["with its type spelled", RAW],
    ["with no type", "export const X = () => <button onClick={go}>Go</button>;"],
    ["closing itself", 'export const X = () => <button aria-label="Go" onClick={go} />;'],
    [
      "whose type changes",
      'export const X = () => <button type={armed ? "submit" : "button"} onClick={go}>Go</button>;',
    ],
    [
      "whose handler is written in place",
      'export const X = () => <button type="button" onClick={() => { if (a > b) go(); }}>Go</button>;',
    ],
  ])("refuses a raw button %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:1`]);
  });

  it.each([
    "src/features/boarding/medical-alert-reveal.tsx",
    "src/components/RollCallMarkTap.tsx",
    "src/components/search/PaletteTrigger.tsx",
    "src/app/shop/[shopSlug]/orders/_components/OrderEditor.tsx",
    "src/components/ui/InlineConfirm.tsx",
    "src/app/(token)/ready/[token]/_components/SaveTicket.tsx",
    "src/app/s/[shopSlug]/_components/ScheduleFilters.tsx",
    "src/app/_components/PasskeyAuthentication.tsx",
    "src/app/global-error.tsx",
  ])("holds in %s", (file) => {
    expect(lint(RAW, file)).toEqual([`${file}:1`]);
  });

  it("names the button to draw instead", () => {
    const { diagnostics, errored } = lintFixtures({ [FILE]: `${RAW}\n` });
    expect(errored).toEqual([]);
    expect(diagnostics.find(({ rule }) => rule === "rawTap")?.message).toMatch(/Draw TapButton/);
  });

  it.each([
    ["TapButton", "export const X = () => <TapButton onClick={go}>Go</TapButton>;"],
    [
      "a submit button, whose form posts without the code",
      'export const X = () => <button type="submit" onClick={go}>Go</button>;',
    ],
    ["a button with no tap handler", 'export const X = () => <button type="button">Go</button>;'],
    [
      "a plain button inside something that takes a tap",
      'export const X = () => <Row onClick={go}><button type="button">Go</button></Row>;',
    ],
    ["the words in a string", 'export const X = "<button onClick={go}>";'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "src/components/RowMenu.test.tsx",
    "src/features/boarding/manifest-deck/X.test.tsx",
    "src/features/boarding/manifest-deck/x.test-support.tsx",
  ])("leaves %s alone", (file) => {
    expect(lint(RAW, file)).toEqual([]);
  });
});
