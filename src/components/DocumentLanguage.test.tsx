// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  ErrorBoundaryIntlProvider,
  useBoundaryTranslations,
} from "@/i18n/ErrorBoundaryIntlProvider";
import { ERROR_BOUNDARY_MESSAGES_BY_LOCALE } from "@/i18n/error-boundary-messages";
import { DocumentLanguage } from "./DocumentLanguage";

function Title() {
  return <p>{useBoundaryTranslations("errorBoundary")("title")}</p>;
}

afterEach(() => {
  cleanup();
  document.documentElement.lang = "en-US";
});

it("gives an error screen the language the reader picked, not the phone's", () => {
  document.documentElement.lang = "es-ES";
  const { rerender } = render(<DocumentLanguage locale="en-US" />);
  const crashed = (
    <ErrorBoundaryIntlProvider messagesByLocale={ERROR_BOUNDARY_MESSAGES_BY_LOCALE}>
      <Title />
    </ErrorBoundaryIntlProvider>
  );
  rerender(crashed);
  expect(screen.getByText(ERROR_BOUNDARY_MESSAGES_BY_LOCALE["en-US"].title)).toBeDefined();

  rerender(<DocumentLanguage locale="es-ES" />);
  rerender(crashed);
  expect(screen.getByText(ERROR_BOUNDARY_MESSAGES_BY_LOCALE["es-ES"].title)).toBeDefined();
});
