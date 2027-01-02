// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tapTargetLinkClass } from "@/components/ui/button";
import { diverTranslator } from "@/i18n/messages";

const diver = diverTranslator("en-US");

// The demo door is a Server Action; rendering the pair needs only its
// reference, not the session and database behind it.
vi.mock("@/app/actions/demo", () => ({ enterDemoAction: vi.fn() }));

const {
  ClosingCta,
  GUIDE_BAND_CLASS,
  GUIDE_BAND_LEDE_CLASS,
  GuideContext,
  GuideHero,
  SourcesFootnote,
} = await import("./guide");
const { ScopePhase, ImportPhase, MovePath, MovePhase } = await import("./guide-phases");
const { FareHarborTransferChoice } = await import("./guide-fareharbor");

afterEach(cleanup);

const offer = { plan: "flat_monthly", monthlyCents: 9_900, basisPoints: 0 } as const;

const TAP_TARGET = tapTargetLinkClass.split(" ");

/** **The external-link arrow travels with the last word**. */
describe("the sources footnote", () => {
  it("glues the arrow to the label with a no-break space", () => {
    render(
      <SourcesFootnote
        locale="en-US"
        sources={[
          { label: "FareHarbor Help — downloading a manifest", url: "https://example.com" },
        ]}
      />,
    );
    const link = screen.getByRole("link", { name: /downloading a manifest/ });
    expect(link.textContent).toBe("FareHarbor Help — downloading a manifest\u00A0↗");
  });

  it("runs its links as 44px targets at a 44px pitch", () => {
    render(
      <SourcesFootnote
        locale="en-US"
        sources={[
          { label: "EVE — exporting a report", url: "https://example.com/a" },
          { label: "EVE — the customer list", url: "https://example.com/b" },
        ]}
      />,
    );
    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveClass(...TAP_TARGET);
    // The targets are the spacing: a gap on top of them would open the list
    // past the 44px each row already is.
    expect(links[0].closest("ul")?.className).not.toMatch(/(?:^|\s)(?:gap|space-y)-(?!0\b)/);
  });
});

/** **The guide's own text links are 44px targets**. */
describe("the guide's back links", () => {
  it("gives the hero's back link a 44px target on a line its text's height", () => {
    render(
      <GuideHero
        offer={offer}
        locale="en-US"
        source="switching-eve"
        eyebrow="E"
        title="T"
        lede="L"
      />,
    );
    const link = screen.getByRole("link", { name: diver("switching.common.backToGuides") });
    expect(link).toHaveClass(...TAP_TARGET);
    // The line keeps the 14px text's own 20px, so the eyebrow below does not move; the target
    // bleeds 12px either side into the hero's padding and the eyebrow's `mt-6`, clear of both.
    expect(link.parentElement).toHaveClass("flex", "h-5", "items-center");
  });

  it("gives the closing band's way back a 44px target", () => {
    renderClosing();
    expect(screen.getByRole("link", { name: "Other switching guides →" })).toHaveClass(
      ...TAP_TARGET,
    );
  });
});

function renderClosing() {
  return render(
    <ClosingCta
      locale="en-US"
      source="switching-eve-close"
      title="Ready?"
      body="Walk the demo first."
      backLabel="Other switching guides →"
    />,
  );
}

/** **One rule at every band join, the concierge's included**. */
describe("the closing band", () => {
  it("is a full-bleed section ruled on top, holding the column's box", () => {
    const { container } = renderClosing();
    const band = container.firstElementChild;
    expect(band?.tagName).toBe("SECTION");
    expect(band).toHaveClass("border-t", "border-border");
    expect(band?.className).not.toMatch(/max-w-|(?:^|\s)p[xy]?-/);
    expect(band?.firstElementChild).toHaveClass(
      "mx-auto",
      "max-w-4xl",
      "px-6",
      "py-16",
      "lg:py-20",
    );
  });
});

function renderContext() {
  return render(<GuideContext locale="en-US" paragraphs={["EVE ran the back office."]} />);
}

/** **The mid-page card sits between two rules**. */
describe("the you-are-here band", () => {
  it("is a full-bleed section ruled below, holding the column's box", () => {
    const { container } = renderContext();
    const band = container.firstElementChild;
    expect(band?.tagName).toBe("SECTION");
    expect(band).toHaveClass("border-b", "border-border");
    expect(band?.className).not.toMatch(/max-w-|(?:^|\s)p[xy]?-/);
    expect(band?.firstElementChild).toHaveClass("mx-auto", "max-w-4xl", "px-6");
  });

  /** **One padding for every eyebrow-and-prose band**. */
  it("pads its box as the move rail's, 64px on a phone and 80 from lg", () => {
    const { container } = renderContext();
    const box = container.firstElementChild?.firstElementChild;
    expect(box).toHaveClass("py-16", "lg:py-20");
    expect(box?.className).toBe(GUIDE_BAND_CLASS);
    cleanup();
    const rail = render(<MovePath locale="en-US">{null}</MovePath>).container;
    expect(rail.firstElementChild?.firstElementChild?.className).toBe(GUIDE_BAND_CLASS);
  });
});

/** **One step from a band's heading to its lede**. */
describe("the move rail's lede", () => {
  it("sits under its heading at the band lede's step", () => {
    render(<MovePath locale="en-US">{null}</MovePath>);
    const heading = screen.getByRole("heading", { name: diver("switching.common.moveTitle") });
    const lede = heading.nextElementSibling;
    expect(lede?.tagName).toBe("P");
    expect(lede?.className).toBe(GUIDE_BAND_LEDE_CLASS);
    expect(lede).toHaveClass("mt-5");
  });
});

/** **A phase's heading shares its marker's centre**. */
describe("a move phase", () => {
  it("sizes its dot marker to the heading's 32px first line, with no nudge", () => {
    render(
      <ol>
        <MovePhase title="What comes across" />
      </ol>,
    );
    const heading = screen.getByRole("heading", { name: "What comes across" });
    // `text-2xl` carries a 32px line (2rem); nothing pads it off the top.
    expect(heading).toHaveClass("text-2xl");
    expect(heading.className).not.toMatch(/(?:^|\s)(?:p[ty]?|m[ty]?)-/);
    const [marker, rail] = Array.from(
      heading.parentElement?.querySelectorAll("[aria-hidden]") ?? [],
    );
    expect(marker.textContent).toBe("");
    expect(marker).toHaveClass("absolute", "top-0", "start-0", "size-8");
    expect(rail).toHaveClass("top-10", "start-4");
  });
});

describe("guide contents and import reference", () => {
  it("offers direct destinations for the guide's mechanics", async () => {
    const { GuideContents } = await import("./guide");
    render(<GuideContents locale="en-US" />);
    const contents = screen.getByRole("navigation", { name: "On this page" });
    expect(contents.querySelectorAll("a")).toHaveLength(5);
    expect(screen.getByRole("link", { name: diver("switching.common.proofLink") })).toHaveAttribute(
      "href",
      "#dive-day",
    );
    expect(
      screen.getByRole("link", { name: diver("switching.common.exportFile") }),
    ).toHaveAttribute("href", "#export");
    expect(
      screen.getByRole("link", { name: diver("switching.common.cutoverLink") }),
    ).toHaveAttribute("href", "#cutover");
  });

  it.each(["en-US", "es-ES"] as const)(
    "offers a destination-only pricing link when requested in %s",
    (locale) => {
      render(<ScopePhase locale={locale} showPricingLink />);
      const link = screen.getByRole("link", {
        name: diverTranslator(locale)("switching.common.seePricing"),
      });
      expect(link).toHaveAttribute("href", "/pricing");
    },
  );

  it("keeps import categories visible and preserves every detail in the expandable reference", async () => {
    const { ScopePhase } = await import("./guide-phases");
    const { container } = render(
      <ol>
        <ScopePhase locale="en-US" />
      </ol>,
    );
    const reference = container.querySelector("details#import-reference");
    expect(reference).not.toHaveAttribute("open");
    expect(reference?.textContent).toContain("Comes across");
    expect(reference?.textContent).toContain("Stays behind");
    // Every row remains in the detailed reference, from the importer-owned registry.
    const { IMPORT_HONESTY_TABLE } = await import("@/lib/records/import");
    expect(reference?.querySelectorAll("li")).toHaveLength(IMPORT_HONESTY_TABLE.length);
  });
});

describe("FareHarbor transfer honesty", () => {
  it.each(["en-US", "es-ES"] as const)(
    "keeps the import completion step within FareHarbor export coverage in %s",
    (locale) => {
      const { container } = render(<ImportPhase locale={locale} source="fareharbor" />);
      expect(container.textContent).toContain(
        locale === "en-US"
          ? "Import contacts, then prepare upcoming trips"
          : "Importa los contactos y prepara las próximas salidas",
      );
      expect(container.textContent).toContain(
        locale === "en-US" ? "do not create upcoming bookings" : "no crean reservas próximas",
      );
      expect(container.textContent).not.toContain(
        diverTranslator(locale)("switching.common.importReadyTitle"),
      );
    },
  );
  it.each(["en-US", "es-ES"] as const)(
    "separates source coverage from supported imports in %s",
    (locale) => {
      render(<ScopePhase locale={locale} source="fareharbor" />);
      const scope = document.querySelector("#scope");
      const reference = document.querySelector("#import-reference");
      expect(scope).toBeTruthy();
      expect(reference).not.toHaveAttribute("open");
      expect(scope?.textContent).toContain(
        locale === "en-US"
          ? "Not in the export described here"
          : "No están en la exportación descrita aquí",
      );
      expect(scope?.textContent).toContain(
        locale === "en-US"
          ? "importing is not a new signature or medical clearance"
          : "importar no equivale a una nueva firma",
      );
      expect(
        screen.queryByRole("heading", { name: /^Comes across$/, hidden: true }),
      ).not.toBeInTheDocument();
    },
  );
  it("states manual responsibilities before the source-specific scope link", () => {
    render(<FareHarborTransferChoice locale="en-US" />);
    expect(
      screen.getByText(diver("marketing.guides.fareharbor.transferChoice.note")),
    ).toBeVisible();
    expect(
      screen.getByText(/Staff reconcile new bookings, changes, and cancellations/),
    ).toBeVisible();
    expect(screen.getByText(/does not replace FareHarbor’s distribution network/)).toBeVisible();
    expect(
      screen.getByRole("link", {
        name: diver("marketing.guides.fareharbor.transferChoice.scopeLink"),
      }),
    ).toHaveAttribute("href", "#scope");
  });
});

it.each(["en-US", "es-ES"] as const)(
  "does not present historical imports as live bookings in %s",
  (locale) => {
    const { container } = render(
      <>
        <FareHarborTransferChoice locale={locale} />
        <ScopePhase locale={locale} source="fareharbor" />
      </>,
    );
    expect(container.textContent).toContain(
      locale === "en-US"
        ? "the import does not create a live roster"
        : "la importación no crea una lista operativa",
    );
    expect(container.textContent).toContain(
      locale === "en-US"
        ? "Imported visits do not create upcoming bookings, orders or roll-call entries"
        : "Las visitas importadas no crean reservas próximas, pedidos ni entradas del pase de lista",
    );
  },
);
