// @vitest-environment jsdom
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { drawn, elementsOf } from "@/test/server-tree";
import { MarketingIllustration } from "./MarketingIllustration";
import { MarketingMockup } from "./MarketingSections";

vi.mock("next/cache", () => ({ cacheLife: vi.fn() }));
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn(async () => null) }));
vi.mock("@/i18n/request", () => ({ requestLocale: vi.fn(async () => "en-US") }));
vi.mock("@/app/actions/demo", () => ({ enterDemoAction: vi.fn() }));

const { default: Home } = await import("@/app/(marketing)/page");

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
    const home = await drawn(Home());
    const mockups = elementsOf(home, MarketingMockup);
    expect(mockups.length).toBeGreaterThan(0);
    for (const mockup of mockups) expect(mockup.props.label).toEqual(expect.any(String));
    const copy = readFileSync(
      join(process.cwd(), "src/i18n/locales/en-US/content/marketing.json"),
      "utf8",
    );
    expect(copy).toContain("discuss");
    expect(copy).toContain("paste");
  });
});
