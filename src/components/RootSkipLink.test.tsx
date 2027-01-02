// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { LOCALE_COOKIE } from "@/i18n/locale-cookie";
import { RootSkipLink } from "./RootSkipLink";

const LABELS = { "en-US": "English words", "es-ES": "Spanish words" };

afterEach(() => {
  cleanup();
  document.cookie = `${LOCALE_COOKIE}=; max-age=0`;
  document.documentElement.lang = "";
});

it("is English in the HTML every reader shares, and the document's language once in the browser", () => {
  document.documentElement.lang = "es-ES";
  expect(renderToString(<RootSkipLink labels={LABELS} />)).toContain("English words");
  render(<RootSkipLink labels={LABELS} />);
  expect(screen.getByRole("link")).toHaveTextContent("Spanish words");
});

it("follows a language picked since, by the time it is reached", () => {
  render(<RootSkipLink labels={LABELS} />);
  document.cookie = `${LOCALE_COOKIE}=es-ES`;
  fireEvent.focus(screen.getByRole("link"));
  expect(screen.getByRole("link")).toHaveTextContent("Spanish words");
});
