// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ThreadEntry } from "@/db/messages/inbound-messages";
import { staffTranslator } from "@/i18n/staff-messages";
import { HOUR_MS } from "@/lib/time/clock";
import { router } from "@/test/client-navigation";
import { anInboundMessage } from "@/test/thread-entry";
import { type ConversationAssist, ConversationSection } from "./ConversationSection";

vi.mock("../details-actions", () => ({ replyToDiverAction: vi.fn() }));

afterEach(cleanup);

const t = staffTranslator("en-US");
const NOW = new Date("2026-07-21T13:30:00.000Z");

const ENTRY: ThreadEntry = {
  direction: "inbound",
  message: anInboundMessage({
    id: "8f000000-1111-4222-8333-444444444444",
    shopId: "9f000000-1111-4222-8333-444444444444",
    personId: "af000000-1111-4222-8333-444444444444",
    channel: "email",
    fromAddress: "lena.vogel@example.org",
    subject: "Samstag",
    body: "Gibt es Platz am Samstag?",
    mediaCount: 0,
    receivedAt: new Date(NOW.getTime() - HOUR_MS),
    answeredAt: null,
    providerMessageId: "ses-1",
    emailMessageId: null,
    inReplyToDeliveryId: null,
    assistLanguage: "de",
    assistTranslation: "Is there room on Saturday?",
    deletedAt: null,
    createdAt: new Date(NOW.getTime() - HOUR_MS),
  }),
};

function renderSection(assist?: ConversationAssist) {
  return render(
    <ConversationSection
      entries={[ENTRY]}
      diverName="Lena Vogel"
      personId="af000000-1111-4222-8333-444444444444"
      locale="en-US"
      timezone="America/Cancun"
      now={NOW}
      removed={false}
      t={t}
      assist={assist}
    />,
  );
}

function assist(overrides: Partial<ConversationAssist> = {}): ConversationAssist {
  return {
    run: vi.fn(async () => ({
      kind: "reply" as const,
      text: "Yes, there is room on the 8:00 boat.",
    })),
    translate: vi.fn(async () => "Ja, auf dem Boot um 8:00 ist Platz."),
    diverLanguage: "German",
    ...overrides,
  };
}

describe("the conversation with the shop's assists on", () => {
  it("shows Claude's translation under the diver's words, not instead of them", () => {
    renderSection(assist());
    expect(screen.getByText("Gibt es Platz am Samstag?")).toBeInTheDocument();
    expect(screen.getByText("Translated from German")).toBeInTheDocument();
    expect(screen.getByText("Is there room on Saturday?")).toBeInTheDocument();
  });

  it("drafts into the reply box, and sends nothing", async () => {
    const user = userEvent.setup();
    const offered = assist();
    renderSection(offered);
    await user.click(screen.getByRole("button", { name: t("assistsFront.conversation.draft") }));
    await waitFor(() =>
      expect(document.getElementById("reply-body")).toHaveValue(
        "Yes, there is room on the 8:00 boat.",
      ),
    );
    // The draft rides with the form, so the send can tell how much of it went out.
    expect(document.querySelector('input[name="assistDraft"]')).toHaveValue(
      "Yes, there is room on the 8:00 boat.",
    );
    expect(router.push).not.toHaveBeenCalled();
  });

  it("keeps the page where it is when the message asks for a booking, and offers the form", async () => {
    const user = userEvent.setup();
    renderSection(
      assist({
        run: vi.fn(async () => ({
          kind: "request" as const,
          href: "/shop/x?call=1",
          text: "Yes, we have room Saturday.",
        })),
      }),
    );
    await user.click(screen.getByRole("button", { name: t("assistsFront.conversation.draft") }));
    await waitFor(() =>
      expect(document.getElementById("reply-body")).toHaveValue("Yes, we have room Saturday."),
    );
    expect(
      screen.getByRole("link", { name: t("assistsFront.conversation.followUp") }),
    ).toHaveAttribute("href", "/shop/x?call=1");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("sits on the Send row", () => {
    renderSection(assist());
    const row = screen.getByRole("button", { name: "Send" }).parentElement;
    expect(row).toContainElement(
      screen.getByRole("button", { name: t("assistsFront.conversation.draft") }),
    );
  });

  it("says why in a toast when nothing came back, and leaves the box alone", async () => {
    const user = userEvent.setup();
    renderSection(
      assist({
        run: vi.fn(async () => ({ kind: "none" as const, reason: "unavailable" as const })),
      }),
    );
    await user.click(screen.getByRole("button", { name: t("assistsFront.conversation.draft") }));
    expect(await screen.findByRole("status")).toHaveTextContent("AI isn’t available right now");
    expect(screen.getByRole("textbox")).toHaveValue("");
  });

  it("translates what the staffer wrote and keeps their words in view", async () => {
    const user = userEvent.setup();
    renderSection(assist());
    const box = screen.getByRole("textbox");
    await user.type(box, "Yes, at 8:00.");
    await user.click(screen.getByRole("button", { name: "Translate into German" }));
    await waitFor(() =>
      expect(document.getElementById("reply-body")).toHaveValue(
        "Ja, auf dem Boot um 8:00 ist Platz.",
      ),
    );
    expect(screen.getByText("What you wrote: Yes, at 8:00.")).toBeInTheDocument();
  });

  it("offers no translation for a diver who writes in the shop's language", () => {
    renderSection(assist({ translate: null, diverLanguage: null }));
    expect(screen.queryByRole("button", { name: /Translate/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: t("assistsFront.conversation.draft") }),
    ).toBeInTheDocument();
  });
});

describe("the conversation with the assists dark", () => {
  it("is the section it always was", () => {
    renderSection(undefined);
    expect(screen.queryByText("Translated from German")).toBeNull();
    expect(screen.queryByText("Is there room on Saturday?")).toBeNull();
    expect(screen.queryByRole("button", { name: t("assistsFront.conversation.draft") })).toBeNull();
  });
});

describe("the conversation once the month's AI allowance is spent", () => {
  it("keeps Draft where it was, disabled, with the day it comes back", () => {
    render(
      <ConversationSection
        entries={[ENTRY]}
        diverName="Lena Vogel"
        personId="af000000-1111-4222-8333-444444444444"
        locale="en-US"
        timezone="America/Cancun"
        now={NOW}
        removed={false}
        t={t}
        assistPausedUntil="AI drafts are back on Aug 1, 2026."
      />,
    );
    expect(
      screen.getByRole("button", { name: t("assistsFront.conversation.draft") }),
    ).toBeDisabled();
    expect(screen.getByText("AI drafts are back on Aug 1, 2026.")).toBeInTheDocument();
  });

  it("draws no Draft at all when the assists are off for any other reason", () => {
    renderSection();
    expect(screen.queryByRole("button", { name: t("assistsFront.conversation.draft") })).toBeNull();
  });
});
