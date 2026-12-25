// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import type { PostcardImage } from "@/lib/after-the-dive/postcard-image";
import { renderDiver } from "@/test/intl";
import { SaveTicket } from "./SaveTicket";

vi.mock("@/lib/after-the-dive/postcard-image", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/after-the-dive/postcard-image")>();
  return { ...actual, drawPostcard: vi.fn() };
});
const { drawPostcard } = await import("@/lib/after-the-dive/postcard-image");

const TICKET: PostcardImage = {
  shopName: "Blue Mantis Divers",
  heading: "Priya Sharma",
  diveDayLine: "Sun, Oct 11",
  facts: [{ label: "Departure", value: "Morning Two-Tank — Molasses Reef" }],
  privateLine: null,
  recordedBy: "Booked with Blue Mantis Divers",
};
const t = diverTranslator("en-US");

let clicked: HTMLAnchorElement[];

beforeEach(() => {
  clicked = [];
  vi.mocked(drawPostcard).mockClear();
  const canvas: { getContext(kind: string): object | null } = HTMLCanvasElement.prototype;
  vi.spyOn(canvas, "getContext").mockReturnValue({ scale: () => {} });
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,QUJD");
  Reflect.deleteProperty(navigator, "share");
  Reflect.deleteProperty(navigator, "canShare");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push(this);
  });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: { ready: Promise.resolve() },
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// Issue #4386: the ticket leaves through the recap postcard's own export.
describe("SaveTicket", () => {
  it("draws the ticket with no borrowed drawing and hands the browser a PNG", async () => {
    renderDiver(<SaveTicket postcard={TICKET} fileName="dive-ticket.png" />);
    fireEvent.click(screen.getByRole("button", { name: t("recap.saveImage.save") }));
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(vi.mocked(drawPostcard).mock.calls[0][1]).toEqual(TICKET);
    expect(vi.mocked(drawPostcard).mock.calls[0][3]).toBeNull();
    expect(clicked[0].getAttribute("download")).toBe("dive-ticket.png");
  });

  it("says so when the export fails", async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null);
    renderDiver(<SaveTicket postcard={TICKET} fileName="dive-ticket.png" />);
    fireEvent.click(screen.getByRole("button", { name: t("recap.saveImage.save") }));
    expect(await screen.findByText(t("recap.saveImage.failed"))).toBeTruthy();
    expect(clicked).toHaveLength(0);
  });
});
