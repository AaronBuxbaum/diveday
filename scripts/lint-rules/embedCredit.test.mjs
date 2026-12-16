import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FRAME = "src/app/s/[shopSlug]/embed/calendar/page.tsx";
const lint = (body, file = FRAME) => refusals({ [file]: `${body}\n` }, "embedCredit");
const HAND_DRAWN =
  'export const F = ({ t }) => <a className="text-xs" href="/">{t("shopChrome.credit")}</a>;';

describe("embedCredit", () => {
  it.each([
    ["an embed page", FRAME],
    ["an Embed component outside embed/", "src/app/s/[shopSlug]/_components/EmbedFooter.tsx"],
  ])("refuses a hand-drawn credit in %s", (_name, file) => {
    expect(lint(HAND_DRAWN, file)).toHaveLength(1);
  });

  it("refuses the key handed to a JSX attribute", () => {
    expect(lint('export const F = () => <Trans id="shopChrome.credit" />;')).toHaveLength(1);
  });

  it.each([
    [
      "a frame that renders EmbedCredit",
      'export const F = ({ t }) => <EmbedCredit href="/">{t("shopChrome.credit")}</EmbedCredit>;',
    ],
    ["a frame with no credit", 'export const F = ({ t }) => <p>{t("shopChrome.other")}</p>;'],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the shopfront's own footer and tests alone", () => {
    expect(lint(HAND_DRAWN, "src/components/PublicShopChrome.tsx")).toEqual([]);
    expect(lint(HAND_DRAWN, "src/app/s/[shopSlug]/_components/EmbedFooter.test.tsx")).toEqual([]);
  });
});
