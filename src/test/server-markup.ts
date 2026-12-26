import type { ReactNode } from "react";
import { act } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { onTestFinished } from "vitest";

export function serverMarkup(ui: ReactNode): HTMLElement {
  const page = document.createElement("div");
  page.innerHTML = renderToString(ui);
  document.body.append(page);
  onTestFinished(() => page.remove());
  return page;
}

export async function wake(page: HTMLElement, ui: ReactNode): Promise<void> {
  const root = await act(async () => hydrateRoot(page, ui));
  onTestFinished(() => act(() => root.unmount()));
}
