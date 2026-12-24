// @vitest-environment jsdom

import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HelpRequestActionResult } from "@/app/shop/[shopSlug]/actions";
import { renderStaff } from "@/test/staff-intl";

const { helpRequestAction } = vi.hoisted(() => ({ helpRequestAction: vi.fn() }));
vi.mock("@/app/shop/[shopSlug]/actions", () => ({ helpRequestAction }));

import { staffTranslator } from "@/i18n/staff-messages";
import { instance } from "@/test/narrow";
import { HandledHelpRequests, HelpRequestControl, HelpRequestProvider } from "./HelpRequestControl";

afterEach(cleanup);

function renderControl(status: "requested" | "acknowledged" = "requested", helper = false) {
  return renderStaff(
    <HelpRequestProvider>
      <HelpRequestControl
        requestId="request-1"
        revision={7}
        status={status}
        helperPersonId={helper ? "person-1" : null}
        helperPersonName={helper ? "Sam Rivera" : null}
        label={helper ? "Change helper" : "Arrange help"}
        crew={[{ personId: "person-1", fullName: "Sam Rivera" }]}
        meetingLine="Departure meeting: North dock · Meet by the blue flag"
      />
    </HelpRequestProvider>,
  );
}

const t = staffTranslator("en-US");

describe("HelpRequestControl", () => {
  it("closes the editor with Escape and returns focus to its action", () => {
    renderControl();
    const action = screen.getByRole("button", { name: "Arrange help" });
    fireEvent.click(action);
    const selector = screen.getByLabelText("Crew member");
    selector.focus();
    fireEvent.keyDown(selector, { key: "Escape" });
    expect(screen.queryByLabelText("Crew member")).toBeNull();
    expect(screen.getByRole("button", { name: "Arrange help" })).toHaveFocus();
  });
  it("opens a read-only inline form with the crew choice and departure instructions", () => {
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "Arrange help" }));
    expect(screen.getByLabelText("Crew member")).toBeTruthy();
    expect(screen.getByText(t("today.helpRequest.speakFirst"))).toBeTruthy();
    expect(screen.getByText("Departure meeting: North dock · Meet by the blue flag")).toBeTruthy();
    expect(screen.getByRole("button", { name: t("today.helpRequest.confirmHelper") })).toBeTruthy();
    expect(document.querySelector('input[name="expectedRevision"]')).toHaveValue("7");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Crew member")).toBeNull();
  });

  it("offers completion only for an assigned helper, with a separate change action", () => {
    const { rerender } = renderControl("acknowledged", true);
    expect(screen.getByRole("button", { name: "Change helper" })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("today.helpRequest.markHandled") })).toBeTruthy();
    expect(document.querySelector('input[name="expectedRevision"]')).toHaveValue("7");
    rerender(
      <HelpRequestProvider>
        <HelpRequestControl
          requestId="request-1"
          revision={7}
          status="acknowledged"
          helperPersonId={null}
          helperPersonName={null}
          label="Arrange help"
          crew={[]}
          meetingLine={null}
        />
      </HelpRequestProvider>,
    );
    expect(screen.getByRole("button", { name: "Arrange help" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("today.helpRequest.markHandled") })).toBeNull();
  });

  it("folds a successful assignment, returns focus, and reopens on the saved helper", async () => {
    const { rerender } = renderControl();
    helpRequestAction.mockResolvedValueOnce({
      ok: true,
      requestId: "request-1",
      effect: "assigned",
      helperPersonId: "person-1",
      revision: 8,
    } satisfies HelpRequestActionResult);
    fireEvent.click(screen.getByRole("button", { name: "Arrange help" }));
    fireEvent.change(screen.getByLabelText("Crew member"), { target: { value: "person-1" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("today.helpRequest.confirmHelper") }));
    });
    expect(screen.queryByLabelText("Crew member")).toBeNull();
    expect(screen.getByRole("button", { name: "Arrange help" })).toHaveFocus();
    rerender(
      <HelpRequestProvider>
        <HelpRequestControl
          requestId="request-1"
          revision={8}
          status="acknowledged"
          helperPersonId="person-1"
          helperPersonName="Sam Rivera"
          label="Change helper"
          crew={[{ personId: "person-1", fullName: "Sam Rivera" }]}
          meetingLine={null}
        />
      </HelpRequestProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Change helper" }));
    expect(screen.getByLabelText("Crew member")).toHaveValue("person-1");
  });
  it("keeps the attempted helper visible after a refused action and form reset", async () => {
    renderControl();
    helpRequestAction.mockResolvedValueOnce({
      ok: false,
      requestId: "request-1",
      intent: "assign",
      reason: "stale",
    } satisfies HelpRequestActionResult);
    fireEvent.click(screen.getByRole("button", { name: "Arrange help" }));
    fireEvent.change(screen.getByLabelText("Crew member"), { target: { value: "person-1" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("today.helpRequest.confirmHelper") }));
    });
    const select = screen.getByLabelText("Crew member");
    const form = select.closest("form");
    if (!form) throw new Error("Missing helper form");
    form.reset();
    expect(select).toHaveValue("person-1");
    expect(screen.getByRole("alert")).toHaveTextContent(t("today.helpRequest.stale"));
  });
  it("does not preselect another crew member when the saved helper is gone", () => {
    renderStaff(
      <HelpRequestProvider>
        <HelpRequestControl
          requestId="request-1"
          revision={7}
          status="acknowledged"
          helperPersonId="person-gone"
          helperPersonName={null}
          label="Arrange help"
          crew={[
            { personId: "person-1", fullName: "Sam Rivera" },
            { personId: "person-2", fullName: "Ana Lopez" },
          ]}
          meetingLine={null}
        />
      </HelpRequestProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Arrange help" }));
    expect(screen.getByLabelText("Crew member")).toHaveValue("");
  });

  it("keeps the saved helper selected while they are still on the crew", () => {
    renderControl("acknowledged", true);
    fireEvent.click(screen.getByRole("button", { name: "Change helper" }));
    expect(screen.getByLabelText("Crew member")).toHaveValue("person-1");
  });
});

describe("HelpRequestProvider", () => {
  async function submitUndo(result: HelpRequestActionResult) {
    helpRequestAction.mockResolvedValueOnce({
      ok: true,
      requestId: "request-9",
      effect: "completed",
      helperPersonId: "person-1",
      revision: 8,
    } satisfies HelpRequestActionResult);
    helpRequestAction.mockResolvedValueOnce(result);
    renderStaff(
      <HelpRequestProvider>
        <HelpRequestControl
          requestId="request-9"
          revision={7}
          status="acknowledged"
          helperPersonId="person-1"
          helperPersonName="Sam Rivera"
          label="Change helper"
          crew={[{ personId: "person-1", fullName: "Sam Rivera" }]}
          meetingLine={null}
        />
      </HelpRequestProvider>,
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("today.helpRequest.markHandled") }));
    });
    expect(await screen.findByText(t("today.helpRequest.completed"))).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    });
  }

  it("shows why an undo was refused, though the handled request has no row", async () => {
    await submitUndo({ ok: false, requestId: "request-9", intent: "undo", reason: "stale" });
    expect((await screen.findByRole("alert")).textContent).toBe(t("today.helpRequest.undoRefused"));
    expect(screen.queryByText(t("today.helpRequest.completed"))).toBeNull();
  });

  it("shows a failed undo that was not a refusal as a plain failure", async () => {
    await submitUndo({ ok: false, requestId: "request-9", intent: "undo", reason: "error" });
    expect((await screen.findByRole("alert")).textContent).toBe(t("today.helpRequest.failed"));
  });

  it("says the request went back to the desk when undo reopened it", async () => {
    await submitUndo({
      ok: true,
      requestId: "request-9",
      effect: "reopened",
      helperPersonId: "person-1",
      revision: 9,
    });
    expect((await screen.findByRole("status")).textContent).toBe(t("today.helpRequest.reopened"));
  });
});

describe("HandledHelpRequests", () => {
  const rows = [
    {
      requestId: "request-4",
      revision: 12,
      helperPersonId: "person-1",
      line: "Ana Lopez: first-timer orientation (Reef · 8:00 AM), with Sam Rivera",
      reopenLabel: "Reopen",
      reopenAriaLabel: "Reopen help for Ana Lopez",
    },
  ];

  it("renders nothing when no request is handled", () => {
    const { container } = renderStaff(
      <HelpRequestProvider>
        <HandledHelpRequests summary="0 handled help requests" rows={[]} />
      </HelpRequestProvider>,
    );
    expect(container.querySelector("details")).toBeNull();
  });

  it("collapses the handled requests and reopens one through the undo transition", async () => {
    renderStaff(
      <HelpRequestProvider>
        <HandledHelpRequests summary="1 handled help request" rows={rows} />
      </HelpRequestProvider>,
    );
    expect(document.querySelector("details")).not.toHaveAttribute("open");
    expect(screen.getByText("1 handled help request")).toBeTruthy();
    helpRequestAction.mockResolvedValueOnce({
      ok: true,
      requestId: "request-4",
      effect: "undone",
      helperPersonId: "person-1",
      revision: 13,
    } satisfies HelpRequestActionResult);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reopen help for Ana Lopez" }));
    });
    const form = instance(helpRequestAction.mock.calls.at(-1)?.[1], FormData);
    expect(Object.fromEntries(form)).toEqual({
      requestId: "request-4",
      expectedRevision: "12",
      helperPersonId: "person-1",
      intent: "undo",
    });
  });

  it("says why a reopen was refused when the request changed", async () => {
    renderStaff(
      <HelpRequestProvider>
        <HandledHelpRequests summary="1 handled help request" rows={rows} />
      </HelpRequestProvider>,
    );
    helpRequestAction.mockResolvedValueOnce({
      ok: false,
      requestId: "request-4",
      intent: "undo",
      reason: "stale",
    } satisfies HelpRequestActionResult);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Reopen help for Ana Lopez" }));
    });
    expect((await screen.findByRole("alert")).textContent).toBe(t("today.helpRequest.undoRefused"));
  });
});

const CREW = [
  { personId: "person-1", fullName: "Sam Rivera" },
  { personId: "person-2", fullName: "Ana Lopez" },
];

/** Two divers on Today who asked for help, under the one provider the page draws. */
function renderTwoDivers() {
  return renderStaff(
    <HelpRequestProvider>
      {["request-a", "request-b"].map((requestId) => (
        <div key={requestId} data-testid={requestId}>
          <HelpRequestControl
            requestId={requestId}
            revision={7}
            status="requested"
            helperPersonId={null}
            helperPersonName={null}
            label="Arrange help"
            crew={CREW}
            meetingLine={null}
          />
        </div>
      ))}
    </HelpRequestProvider>,
  );
}

async function assign(requestId: string) {
  helpRequestAction.mockResolvedValueOnce({
    ok: true,
    requestId,
    effect: "assigned",
    helperPersonId: "person-1",
    revision: 8,
  } satisfies HelpRequestActionResult);
  const row = within(screen.getByTestId(requestId));
  fireEvent.click(row.getByRole("button", { name: "Arrange help" }));
  fireEvent.change(row.getByLabelText("Crew member"), { target: { value: "person-1" } });
  await act(async () => {
    fireEvent.click(row.getByRole("button", { name: t("today.helpRequest.confirmHelper") }));
  });
}

describe("two divers' help requests on Today", () => {
  it("keeps the first diver's editor folded when the second diver's answer arrives", async () => {
    renderTwoDivers();
    await assign("request-a");
    const first = within(screen.getByTestId("request-a"));
    expect(first.queryByLabelText("Crew member")).toBeNull();

    await assign("request-b");

    expect(first.queryByLabelText("Crew member")).toBeNull();
  });

  it("keeps an editor the desk reopened when another diver's answer arrives", async () => {
    renderTwoDivers();
    await assign("request-a");
    const first = within(screen.getByTestId("request-a"));
    fireEvent.click(first.getByRole("button", { name: "Arrange help" }));
    fireEvent.change(first.getByLabelText("Crew member"), { target: { value: "person-2" } });

    await assign("request-b");

    expect(first.getByLabelText("Crew member")).toHaveValue("person-2");
  });
});
