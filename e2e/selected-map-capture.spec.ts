import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import {
  mapIsReady,
  mapPaintDiagnostics,
  waitForMapTilesToSettle,
  waitForSelectedMapToSettle,
} from "./selected-map-capture";
import { E2E_FROZEN_CLOCK } from "./servers";
import { capture } from "./visual-harness";
import { withRendererBound } from "./visual-renderer";

async function renderSelectedMap(page: Page) {
  await page.setContent(`
    <div class="leaflet-container"><div class="leaflet-map-pane">
      <div class="leaflet-site-marker"><button class="ring-4">Site</button></div>
      <div class="leaflet-popup">Selected site</div>
      <div class="leaflet-tile-pane"><img class="leaflet-tile leaflet-tile-loaded" style="opacity:0"
        src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='256' height='256'/%3E"></div>
    </div></div>`);
  await page.locator("img").evaluate((tile: HTMLImageElement) => tile.decode());
}

const readiness = (page: Page) =>
  withRendererBound(
    page,
    "map readiness regression",
    15_000,
    page.evaluate(mapIsReady, true),
    false,
  );

test("selected map readiness rejects loaded tiles until their fade has finished", async ({
  page,
}) => {
  await renderSelectedMap(page);
  expect(await readiness(page)).toBe(false);
  await page.locator("img").evaluate((tile) => {
    tile.style.opacity = "1";
  });
  expect(await readiness(page)).toBe(true);
  await page
    .locator(".leaflet-map-pane")
    .evaluate((pane) => pane.classList.add("leaflet-pan-anim"));
  expect(await readiness(page)).toBe(false);
});

test("map readiness rejects zooming on the pane Leaflet actually animates", async ({ page }) => {
  await renderSelectedMap(page);
  await page.locator("img").evaluate((tile) => {
    tile.style.opacity = "1";
  });
  await page.locator(".leaflet-map-pane").evaluate((pane) => {
    pane.classList.add("leaflet-zoom-anim");
  });
  expect(await readiness(page)).toBe(false);
});

test("map readiness rejects a tile pane that cannot paint opaque tiles", async ({ page }) => {
  await renderSelectedMap(page);
  await page.locator("img").evaluate((tile) => {
    tile.style.opacity = "1";
  });
  const pane = page.locator(".leaflet-tile-pane");
  for (const [property, value] of [
    ["opacity", "0"],
    ["opacity", "0.5"],
    ["visibility", "hidden"],
    ["display", "none"],
  ] as const) {
    await pane.evaluate(
      (element, [name, setting]) => {
        element.style.setProperty(name, setting);
      },
      [property, value],
    );
    expect(await readiness(page), `${property}: ${value} must not be ready`).toBe(false);
    await pane.evaluate((element, name) => element.style.removeProperty(name), property);
  }
  expect(await readiness(page)).toBe(true);
});

test("map paint diagnostics bound the sample and report ancestor visibility", async ({ page }) => {
  await renderSelectedMap(page);
  await page.locator(".leaflet-tile-pane").evaluate((pane) => {
    pane.style.opacity = "0";
    const tile = pane.querySelector("img");
    if (!tile) throw new Error("Tile fixture is missing");
    for (let index = 0; index < 10; index++) pane.append(tile.cloneNode());
  });
  const sample = await page.evaluate(mapPaintDiagnostics);
  expect(sample.tileCount).toBe(11);
  expect(sample.tiles).toHaveLength(8);
  expect(sample.tiles?.[0]?.ancestors).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ className: "leaflet-tile-pane", opacity: "0" }),
    ]),
  );
});

for (const [name, wait] of [
  ["selected", waitForSelectedMapToSettle],
  ["tooltip", waitForMapTilesToSettle],
] as const) {
  for (const clock of ["frozen", "advancing"] as const) {
    test(`${name} map wait polls the resolved readiness boolean with ${clock} clock`, async ({
      page,
    }) => {
      if (clock === "advancing") await page.clock.install({ time: E2E_FROZEN_CLOCK });
      await renderSelectedMap(page);
      if (name === "tooltip") {
        await page.locator(".leaflet-popup").evaluate((popup) => popup.remove());
        await page.locator("button").evaluate((marker) => marker.classList.remove("ring-4"));
      }
      let sampled!: () => void;
      const firstSample = new Promise<void>((resolve) => {
        sampled = resolve;
      });
      // Observe a completed predicate call, whether it runs through the old
      // waitForFunction path or the driver-side evaluate path. No elapsed-time guess.
      const originals = {
        evaluate: page.evaluate,
        waitForFunction: page.waitForFunction,
      };
      for (const method of ["evaluate", "waitForFunction"] as const) {
        Object.defineProperty(page, method, {
          configurable: true,
          value: (...args: unknown[]) => {
            const work: Promise<unknown> = Reflect.apply(originals[method], page, args);
            if (args[0] === mapIsReady) void work.then(sampled, () => undefined);
            return work;
          },
        });
      }
      let settled = false;
      const pending = wait(page).then(() => {
        settled = true;
      });
      void pending.catch(() => undefined);
      try {
        await Promise.race([firstSample, pending]);
        await expect(page.locator("img")).toHaveCSS("opacity", "0");
        expect(settled, "a Promise resolving false must not count as a ready map").toBe(false);
        await page.locator("img").evaluate((tile) => {
          tile.style.opacity = "1";
        });
        await pending;
        expect(settled).toBe(true);
      } finally {
        try {
          await page.locator("img").evaluate((tile) => {
            tile.style.opacity = "1";
          });
          await pending.catch(() => undefined);
        } finally {
          for (const method of ["evaluate", "waitForFunction"] as const) {
            Object.defineProperty(page, method, {
              configurable: true,
              writable: true,
              value: originals[method],
            });
          }
        }
      }
    });
  }
}

test("selected map readiness is checked again after document painting", async ({ page }) => {
  await renderSelectedMap(page);
  await withRendererBound(
    page,
    "install paint-induced pending tile",
    15_000,
    page.evaluate(() => {
      const tile = document.querySelector<HTMLImageElement>("img");
      if (!tile) throw new Error("Tile fixture is missing");
      tile.style.opacity = "1";
      const scroll = window.scrollTo;
      window.scrollTo = (...args: unknown[]) => {
        document.documentElement.dataset.paintScrolled = "true";
        tile.style.opacity = "0";
        Reflect.apply(scroll, window, args);
      };
    }),
    undefined,
  );
  await expect(
    capture(page, "selected-map-readiness-regression", "dark", {
      beforeShot: async () => {
        expect(await readiness(page)).toBe(true);
      },
      beforeScreenshot: async () => {
        await expect(page.locator("html")).toHaveAttribute("data-paint-scrolled", "true");
        expect(await readiness(page)).toBe(false);
        // Release the pending tile only after the paint pass has exposed it.
        await page.locator("img").evaluate((tile) => {
          tile.style.opacity = "1";
        });
        await waitForSelectedMapToSettle(page);
        throw new Error("Settled after paint, before shutter");
      },
    }),
  ).rejects.toThrow("Settled after paint, before shutter");
});

test("tooltip map readiness requires opaque tiles without requiring a selected popup", async ({
  page,
}) => {
  await renderSelectedMap(page);
  await page.locator(".leaflet-popup").evaluate((popup) => popup.remove());
  await page.locator("button").evaluate((marker) => marker.classList.remove("ring-4"));
  const ready = () =>
    withRendererBound(
      page,
      "tooltip map readiness regression",
      15_000,
      page.evaluate(mapIsReady, false),
      false,
    );
  expect(await ready()).toBe(false);
  await page.locator("img").evaluate((tile) => {
    tile.style.opacity = "0.5";
  });
  expect(await ready()).toBe(false);
  await page.locator("img").evaluate((tile) => {
    tile.style.opacity = "1";
  });
  expect(await ready()).toBe(true);
  // The selected-popup contract must not silently become the weaker tooltip one.
  expect(await readiness(page)).toBe(false);
  await page
    .locator(".leaflet-map-pane")
    .evaluate((pane) => pane.classList.add("leaflet-pan-anim"));
  expect(await ready()).toBe(false);
});
