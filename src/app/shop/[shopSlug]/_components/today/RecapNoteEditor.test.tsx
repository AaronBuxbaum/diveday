// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ledgerKindColumnClass } from "@/components/ui/ledger";
import { staffTranslator } from "@/i18n/staff-messages";
import { RecapNoteEditor } from "./RecapNoteEditor";

afterEach(cleanup);

const t = staffTranslator("en-US");

/**
 * The e2e fleet reaches this component only through `seed-evening`, which moves a day's departures
 * behind the frozen `DIVEDAY_CLOCK` (one process-wide instant at 09:30 shop-local, so nothing
 * seeded is `ended` otherwise). These are the assertions that would need a browser to hold
 * otherwise.
 */
describe("the settled station's post-trip recap note", () => {
  it("states the note it already holds at rest, so a closed row still answers 'is there one?'", () => {
    render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: "Eagle ray on the second dive!",
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
        }}
      />,
    );
    // Twice: once as the summary's quiet line, once as the textarea's value.
    expect(screen.getAllByText("Eagle ray on the second dive!")).not.toHaveLength(0);
    expect(screen.getByRole("textbox", { name: t("trips.recapNote.heading") })).toHaveValue(
      "Eagle ray on the second dive!",
    );
  });

  it("says so plainly when there is no note, rather than showing an empty line", () => {
    render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: null,
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
        }}
      />,
    );
    expect(screen.getByText(t("trips.recapNote.emptySummary"))).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: t("trips.recapNote.heading") })).toHaveValue("");
  });

  it("stays closed until it is opened — the departures list is a reconciliation, not a form", () => {
    const { container } = render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: null,
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
        }}
      />,
    );
    expect(container.querySelector("details")?.open).toBe(false);
  });

  it("re-opens with its confirmation after a save, so the outcome is never hidden behind a caret", () => {
    // The same rule the trip About panel's rows carry: a form whose result lands inside
    // a closed disclosure is a form the staffer cannot see worked.
    const { container } = render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: "Thanks for diving with us.",
          saved: true,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
        }}
      />,
    );
    expect(container.querySelector("details")?.open).toBe(true);
    expect(
      screen.getByText(/Recap note saved\. It rides along on every diver’s recap\./),
    ).toBeInTheDocument();
  });

  it("renders the recap send controls under the post-trip disclosure", () => {
    render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: null,
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
          tripId: "trip-123",
          recapSendAction: vi.fn(),
          toggleRecapAutoSendPauseAction: vi.fn(),
          recapAutoSendAt: new Date("2026-08-16T16:00:00.000Z"),
          recapAutoSendPaused: false,
          recapNowMs: new Date("2026-08-16T12:00:00.000Z").getTime(),
        }}
      />,
    );
    expect(screen.getByText(t("closeout.recap.summaryHeading"))).toBeInTheDocument();
    expect(screen.getByText(/Automatic recap sending begins in/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("closeout.recap.pause") })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("closeout.recap.send") })).toBeInTheDocument();
  });

  it("says the recap is waiting to send exactly once, open or closed", () => {
    // The station always passes `recapStatusSummary` — the same status text the summary row and the
    // send line would otherwise both say.
    render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: null,
          saved: true,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
          tripId: "trip-123",
          recapSendAction: vi.fn(),
          toggleRecapAutoSendPauseAction: vi.fn(),
          recapAutoSendAt: new Date("2026-08-16T16:00:00.000Z"),
          recapAutoSendPaused: false,
          recapNowMs: new Date("2026-08-16T12:00:00.000Z").getTime(),
          recapStatusSummary: "This recap will go out automatically in about 1 hour.",
        }}
      />,
    );
    expect(
      screen.getAllByText("This recap will go out automatically in about 1 hour."),
    ).toHaveLength(1);
  });

  it("locks the note and photo controls after the recap is sent", () => {
    render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: "Thanks for diving with us.",
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
          recapSentAt: new Date("2026-08-16T16:00:00.000Z"),
          recapSentAtLabel: "4:00 PM",
          photos: [
            {
              id: "photo-1",
              imageUrl: "https://img.example/photo.jpg",
              caption: null,
              diverName: "Rae R.",
              bookingId: "booking-1",
            },
          ],
          deletePhotoAction: vi.fn(),
          uploadCrewPhotoAction: vi.fn(),
          deleteCrewPhotoAction: vi.fn(),
        }}
      />,
    );
    expect(screen.getByRole("textbox", { name: t("trips.recapNote.heading") })).toBeDisabled();
    expect(
      screen.getAllByText("This recap was sent at 4:00 PM. The note and photos are now locked.")[0],
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Add a photo")).not.toBeInTheDocument();
  });

  it("adds a crew photo with one control, drawn as the gallery's next cell", () => {
    render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: null,
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
          crewPhotos: [{ id: "crew-1", imageUrl: "https://img.example/crew.jpg" }],
          uploadCrewPhotoAction: vi.fn(),
          deleteCrewPhotoAction: vi.fn(),
        }}
      />,
    );
    const picker = screen.getByLabelText("Add a photo");
    expect(picker).toHaveAttribute("type", "file");
    // No second step: picking the photo is what sends it.
    expect(screen.queryByRole("button", { name: /upload/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Choose a photo" })).not.toBeInTheDocument();
    // The tile sits in the same list as the photo it will join.
    const gallery = screen
      .getByRole("img", { name: t("closeout.crewPhotos.photoAlt") })
      .closest("ul");
    expect(gallery).toContainElement(picker);
  });
});

describe("the recap's photos with recap photos switched off", () => {
  it("adds no crew photo, and keeps every photo already there with its Remove", () => {
    render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: null,
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
          crewPhotos: [{ id: "crew-1", imageUrl: "https://img.example/crew.jpg" }],
          photos: [
            {
              id: "diver-1",
              imageUrl: "https://img.example/diver.jpg",
              caption: null,
              diverName: "Ava After",
              bookingId: "booking-1",
            },
          ],
          uploadCrewPhotoAction: vi.fn(),
          deleteCrewPhotoAction: vi.fn(),
          deletePhotoAction: vi.fn(),
          photosOn: false,
        }}
      />,
    );
    expect(screen.queryByLabelText("Add a photo")).not.toBeInTheDocument();
    // What is there stays, so staff can still take one down.
    expect(
      screen.getByRole("img", { name: t("closeout.crewPhotos.photoAlt") }),
    ).toBeInTheDocument();
    expect(document.querySelectorAll('input[name="photoId"]').length).toBeGreaterThanOrEqual(2);
    // Said once, above the galleries: divers see none of these.
    expect(screen.getAllByText(t("trips.recapPhotos.hiddenFromDivers"))).toHaveLength(1);
  });

  it("draws no empty crew gallery to add to", () => {
    render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: null,
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
          uploadCrewPhotoAction: vi.fn(),
          deleteCrewPhotoAction: vi.fn(),
          photosOn: false,
        }}
      />,
    );
    expect(screen.queryByText(t("closeout.crewPhotos.heading"))).not.toBeInTheDocument();
    // No photos, nothing hidden: the line has nothing to say.
    expect(screen.queryByText(t("trips.recapPhotos.hiddenFromDivers"))).not.toBeInTheDocument();
  });
});

describe("the recap row at rest", () => {
  const WAITING = "This recap will go out automatically in about 3 hours.";

  function renderClosed() {
    return render(
      <RecapNoteEditor
        context={{
          action: vi.fn(),
          shoutout: null,
          saved: false,
          t,
          locale: "en-US",
          timeZone: "America/New_York",
          recapStatusSummary: WAITING,
        }}
      />,
    );
  }

  /** **The sentence keeps the words that are its meaning**. */
  it("gives the status sentence two lines until one holds it, rather than lose its time", () => {
    renderClosed();
    const note = screen.getByText(WAITING);
    expect(note.closest("summary")).not.toBeNull();
    expect(note).toHaveClass("max-md:line-clamp-2", "md:truncate");
    expect(note.className).not.toMatch(/(?:^|\s)(?:sm:)?truncate(?:\s|$)/);
    expect(note).not.toHaveClass("max-sm:line-clamp-2");
  });

  /** **One row anatomy under the settled station's rule**. */
  it("lays its word and note on the ledger's kind column and sentence edge", () => {
    const { container } = renderClosed();
    const summary = container.querySelector("summary");
    const [label, note] = [...(summary?.children ?? [])];
    expect(label).toHaveTextContent(t("closeout.recap.summaryHeading"));
    expect(label).toHaveClass(ledgerKindColumnClass, "shrink-0");
    expect(note).toHaveTextContent(WAITING);
    expect(summary).toHaveClass("gap-x-3");
    expect(summary?.className).not.toMatch(/(?:^|\s)(?:sm:)?gap-2(?:\s|$)/);
    // The caret is last, so nothing stands before the word; and with it gone
    // from the start, the stacked note has no caret to clear.
    expect(summary?.lastElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(summary?.lastElementChild).toHaveClass("ms-auto");
    expect(note.className).not.toMatch(/(?:^|\s)ps-/);
  });

  /** **The card's last line sits as far from its foot as its first from its top**. */
  it("lets its target overhang the card's foot at rest, and only at rest", () => {
    const { container } = renderClosed();
    const summary = container.querySelector("summary");
    expect(summary).toHaveClass("min-h-11", "sm:py-3", "sm:-mb-3", "sm:group-open/recap:mb-0");
    expect(summary?.className).not.toMatch(/(?:^|\s)-mb-/);
  });
});
