// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import type { ElearningQuery } from "@/lib/training/elearning-check";
import { instance } from "@/test/narrow";
import { ElearningCheck } from "./ElearningCheck";
import { elearningCheckCopy } from "./elearning-check-copy";

const staff = staffTranslator("en-US");

/**
 * "Check eLearning with PADI" beside a course student's materials tick
 * (H-20261008-padi-elearning-check): there only when the extension is, and only while there is
 * something to tick.
 */

vi.mock("@/components/useCertCheckExtension", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/useCertCheckExtension")>()),
  requestElearningPage: vi.fn(),
}));
const { requestElearningPage } = await import("@/components/useCertCheckExtension");

const query: ElearningQuery = {
  agency: "padi",
  firstName: "Lena",
  lastName: "Ortiz",
  email: "lena.ortiz@example.com",
  courseTitle: "PADI Open Water Diver",
};
const copy = elearningCheckCopy(staffTranslator("en-US"));

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-diveday-cert-check");
});

function renderCheck(props: Partial<Parameters<typeof ElearningCheck>[0]> = {}) {
  const action = vi.fn<Parameters<typeof ElearningCheck>[0]["action"]>(async () => ({
    ok: true,
    verdict: "no_record",
  }));
  render(
    <ElearningCheck
      query={query}
      bookingId="b-1"
      materialsDone={false}
      action={action}
      copy={copy}
      {...props}
    />,
  );
  return action;
}

describe("ElearningCheck", () => {
  it("draws nothing without the extension", () => {
    renderCheck();
    expect(
      screen.queryByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
    ).toBeNull();
  });

  it("offers the check when the extension is here and the materials are not done", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    renderCheck();
    expect(
      screen.getByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
    ).toBeInTheDocument();
  });

  it("offers nothing once the materials are done, or for a seat it cannot search", () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    renderCheck({ materialsDone: true });
    renderCheck({ query: null });
    expect(
      screen.queryByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
    ).toBeNull();
  });

  it("asks the extension, then hands the page it read to the server", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestElearningPage).mockResolvedValue({ ok: true, pageText: "No results found" });
    const action = renderCheck();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
      );
    });
    expect(requestElearningPage).toHaveBeenCalledWith(query);
    expect(await screen.findByText(copy.noRecord)).toBeInTheDocument();
    const formData = instance(action.mock.calls[0]?.[1], FormData);
    expect(formData.get("bookingId")).toBe("b-1");
    expect(formData.get("pageText")).toBe("No results found");
  });

  it("says it could not read PADI when the extension comes back empty-handed", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestElearningPage).mockResolvedValue({ ok: false, reason: "fill_failed" });
    const action = renderCheck();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
      );
    });
    expect(
      await screen.findByText(staff("trips.roster.elearningCheck.unreadable")),
    ).toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();
  });

  /** Domain review R4 (adversarial) nit: signed out is said as such, as DiveChek's check says it. */
  it("tells a staffer signed out of PADI to sign in first, and sends the server nothing", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestElearningPage).mockResolvedValue({ ok: false, reason: "signed_out" });
    const action = renderCheck();
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
      );
    });
    expect(
      await screen.findByText("Sign in to the PADI Pros’ Site first, then check again."),
    ).toBeInTheDocument();
    expect(screen.queryByText(staff("trips.roster.elearningCheck.unreadable"))).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });

  /** Domain review R4-5: with the extension here and PADI's checks off, say who can turn them on. */
  it("says the shop's PADI checks are off, with the extension here and nothing to check", () => {
    const off =
      "PADI checks are off for this shop. An owner or manager can turn them on in Settings, Features.";
    renderCheck({ query: null, offNote: off });
    expect(screen.queryByText(off)).toBeNull();
    cleanup();
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    renderCheck({ query: null, offNote: off });
    expect(screen.getByText(off)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
    ).toBeNull();
    cleanup();
    renderCheck({ query: null, offNote: off, materialsDone: true });
    expect(screen.queryByText(off)).toBeNull();
  });

  it("says so when an Undo changes nothing, even while the materials read as done", async () => {
    document.documentElement.setAttribute("data-diveday-cert-check", "1.10.0");
    vi.mocked(requestElearningPage).mockResolvedValue({ ok: true, pageText: "x" });
    const action = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        verdict: "complete",
        evidence: "done",
        undo: { bookingId: "b-1", markedAt: "2026-10-01T09:00:00.000Z" },
      })
      .mockResolvedValueOnce({ ok: true, verdict: "already_done" });
    const view = render(
      <ElearningCheck
        query={query}
        bookingId="b-1"
        materialsDone={false}
        action={action}
        copy={copy}
      />,
    );
    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
      );
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: copy.undo }));
    });
    // The row settles to done (a colleague's tick stands) after the refresh.
    view.rerender(
      <ElearningCheck query={query} bookingId="b-1" materialsDone action={action} copy={copy} />,
    );
    expect(await screen.findByText(copy.alreadyDone)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: staff("trips.roster.elearningCheck.check") }),
    ).toBeNull();
  });
});
