// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CancelledRollCallBanner } from "./CancelledRollCallBanner";
import { TRANSLATORS, t } from "./diver-roll-call-test-fixtures";

afterEach(cleanup);

describe("CancelledRollCallBanner", () => {
  for (const [locale, words] of Object.entries(TRANSLATORS)) {
    it(`says the roll call is closed when nobody was counted (${locale})`, () => {
      render(<CancelledRollCallBanner state="closed" t={words} />);
      expect(screen.getByRole("status")).toHaveTextContent(
        words("manifest.cancelledRollCallClosed"),
      );
    });

    it(`says the count stays open once it had begun (${locale})`, () => {
      render(<CancelledRollCallBanner state="still_counting" t={words} />);
      expect(screen.getByRole("status")).toHaveTextContent(
        words("manifest.cancelledRollCallStillCounting"),
      );
    });
  }

  it("draws nothing for a departure that is not cancelled", () => {
    const { container } = render(<CancelledRollCallBanner state={null} t={t} />);
    expect(container).toBeEmptyDOMElement();
  });
});
