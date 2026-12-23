// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { CardToProcess } from "@/features/certifications/agency-processing";
import { staffTranslator } from "@/i18n/staff-messages";
import { DAY_MS } from "@/lib/time/clock";
import { instance } from "@/test/narrow";
import { CardsToProcess } from "./CardsToProcess";

afterEach(cleanup);

const t = staffTranslator("en-US");
const now = new Date("2026-12-01T12:00:00Z");
const since = now.getTime() - 60 * DAY_MS;

function card(
  id: string,
  fullName: string,
  issuedAt: Date,
  agency: CardToProcess["agency"] = "padi",
): CardToProcess {
  return {
    kind: "level",
    what: { kind: "level", level: "open_water" },
    certificationId: id,
    agency,
    issuedAt,
    processedAt: null,
    personId: `p-${id}`,
    fullName,
    courseId: null,
  };
}

describe("CardsToProcess", () => {
  it("groups interleaved agencies in first-seen order and preserves each card order", () => {
    const padiFirst = card("padi-1", "Ana PADI", new Date(since + 55 * DAY_MS));
    const ssi = card("ssi-1", "Ben SSI", new Date(since + 56 * DAY_MS), "ssi");
    const padiSecond = card("padi-2", "Cora PADI", new Date(since + 57 * DAY_MS));
    render(
      <CardsToProcess
        cards={[padiFirst, ssi, padiSecond]}
        markProcessed={() => {}}
        now={now}
        locale="en-US"
        timeZone="UTC"
        t={t}
      />,
    );

    const padiLine = screen.getByText("2 cards to process with PADI");
    const ssiLine = screen.getByText("1 card to process with SSI");
    expect(
      padiLine.compareDocumentPosition(ssiLine) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const padiNames = within(instance(padiLine.parentElement, HTMLElement))
      .getAllByRole("listitem")
      .map((item) => item.querySelector(".font-medium")?.textContent);
    expect(padiNames).toEqual(["Ana PADI", "Cora PADI"]);
    expect(within(instance(ssiLine.parentElement, HTMLElement)).getByText("Ben SSI")).toBeTruthy();
  });

  it("calls out only a card waiting past 30 days", () => {
    render(
      <CardsToProcess
        cards={[
          card("late", "Cora Late", new Date(now.getTime() - 31 * DAY_MS)),
          card("fresh", "Dev Fresh", new Date(now.getTime() - 5 * DAY_MS)),
        ]}
        markProcessed={() => {}}
        now={now}
        locale="en-US"
        timeZone="UTC"
        t={t}
      />,
    );
    expect(screen.getAllByText(t("courses.processing.late"))).toHaveLength(1);
    expect(screen.getByText("2 cards to process with PADI")).toBeTruthy();
  });
});
