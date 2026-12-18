// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { useHydrated } from "./use-hydrated";

function Flag() {
  return <span data-hydrated={useHydrated() ? "true" : undefined}>flag</span>;
}

afterEach(cleanup);

it("is false in the server's markup and true once the client has hydrated it", async () => {
  const html = renderToString(<Flag />);
  expect(html).not.toContain("data-hydrated");
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  await act(async () => {
    hydrateRoot(container, <Flag />);
  });
  expect(container.querySelector("span")?.getAttribute("data-hydrated")).toBe("true");
  container.remove();
});

it("is true after a plain client render", () => {
  render(<Flag />);
  expect(screen.getByText("flag").getAttribute("data-hydrated")).toBe("true");
});
