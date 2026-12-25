// @vitest-environment jsdom
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-i18n-request";
import "@/test/harness";
import { diverTranslator } from "@/i18n/messages";
import { anElement } from "@/test/element-of";
import { drawn, elementsOf } from "@/test/server-tree";
import { MarketingIllustration } from "./MarketingIllustration";

vi.mock("@/app/actions/demo", () => ({ enterDemoAction: vi.fn() }));

const { default: Home } = await import("@/app/(marketing)/page");
const { HomeWalkSection } = await import("@/app/_components/HomeWalkSection");

afterEach(cleanup);

describe("MarketingIllustration", () => {
  for (const locale of ["en-US", "es-ES"] as const) {
    for (const scene of ["harbor", "classroom", "gear-handover"] as const) {
      it(`labels the ${scene} scene as illustration in ${locale} and reserves its space`, () => {
        const t = diverTranslator(locale);
        const { container } = render(<MarketingIllustration scene={scene} locale={locale} />);
        const image = screen.getByRole("img", { name: t(`marketing.illustrations.${scene}Alt`) });
        expect(image).toHaveAttribute("width", "1536");
        expect(image).toHaveAttribute("height", "1024");
        expect(image).toHaveAttribute("loading", "lazy");
        expect(image).toHaveAttribute("srcset");
        expect(container.querySelector("figcaption")).toBeNull();
        expect(statSync(join(process.cwd(), `public/marketing/${scene}.webp`)).size).toBeLessThan(
          500_000,
        );
      });
    }
  }
  it("keeps product mockups alongside the website help and embeds copy", async () => {
    const [walk] = elementsOf(await drawn(Home()), HomeWalkSection);
    document.body.innerHTML = renderToStaticMarkup(anElement(walk));
    const mockups = screen.getAllByRole("img", { hidden: true });
    expect(mockups.length).toBeGreaterThan(0);
    for (const mockup of mockups) expect(mockup).toHaveAccessibleName();
    const copy = readFileSync(
      join(process.cwd(), "src/i18n/locales/en-US/content/marketing.json"),
      "utf8",
    );
    expect(copy).toContain("discuss");
    expect(copy).toContain("paste");
  });
});
