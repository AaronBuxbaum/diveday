// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AssistConversationButton } from "./AssistConversationButton";
import { noteDraft } from "./AssistDraftButton";

afterEach(cleanup);

const failures = {
  unavailable: "Away",
  declined: "Declined",
  "nothing-to-answer": "Answered",
  "draft-exists": "Exists",
};

function composer(run: () => Promise<{ kind: "reply"; text: string }>) {
  render(
    <form>
      <textarea id="reply" defaultValue="" />
      <input type="hidden" name="assistDraft" defaultValue="" />
      <AssistConversationButton
        run={run}
        fieldId="reply"
        label="Draft"
        pendingLabel="Drafting…"
        followUpLabel="Open"
        failures={failures}
      />
    </form>,
  );
  return document.querySelector<HTMLInputElement>('input[name="assistDraft"]');
}

describe("the draft a reply started from", () => {
  it("goes with the form, so the send can tell a draft sent as is from one replaced", async () => {
    const note = composer(async () => ({ kind: "reply", text: "Two seats left." }));
    expect(note?.value).toBe("");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Draft" })));
    expect(note?.value).toBe("Two seats left.");
  });

  it("follows a draft into the diver's language, and starts none for the staffer's own words", () => {
    const note = composer(async () => ({ kind: "reply", text: "x" }));
    noteDraft("reply", "Quedan dos plazas.", true);
    expect(note?.value).toBe("");
    noteDraft("reply", "Two seats left.");
    noteDraft("reply", "Quedan dos plazas.", true);
    expect(note?.value).toBe("Quedan dos plazas.");
  });
});
