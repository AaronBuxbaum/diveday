// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waiverSendCopy } from "@/app/actions/waiver-send-types";
import type { HeldSendOutcome } from "@/db/messages/held-sends";
import { staffTranslator } from "@/i18n/staff-messages";
import { renderStaff } from "@/test/staff-intl";
import { WaiverDeliveryActions } from "./WaiverDeliveryActions";

type WaiverOutcome = Extract<HeldSendOutcome, { kind: "waiver_send" }>;
const NOTHING: WaiverOutcome = {
  kind: "waiver_send",
  channel: "email",
  sent: [],
  links: [],
  alreadyDone: [],
  errors: [],
};
const held = vi.hoisted(() => ({
  holdSendAction: vi.fn(async (_formData: FormData) => ({ id: "held-1", runAt: 0, holdMs: 0 })),
  undoHeldSendAction: vi.fn(async () => true),
  releaseHeldSendAction: vi.fn(),
}));
vi.mock("@/app/actions/held-sends", () => held);

const sendCopy = waiverSendCopy(staffTranslator("en-US"));

function actions(children = "Paper") {
  return (
    <WaiverDeliveryActions
      personId="person-1"
      hasEmail
      hasPhone
      channelStates={{ email: "failed", sms: "unknown", link: "unknown" }}
      sendCopy={sendCopy}
    >
      {children}
    </WaiverDeliveryActions>
  );
}

async function tap(user: ReturnType<typeof userEvent.setup>, name: RegExp, outcome: WaiverOutcome) {
  held.releaseHeldSendAction.mockResolvedValueOnce({ status: "done", outcome });
  await user.click(screen.getByRole("button", { name }));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("WaiverDeliveryActions", () => {
  it("says a channel's last failure in the button's own name", () => {
    renderStaff(actions());
    expect(
      screen.getByRole("button", {
        name: new RegExp(staffTranslator("en-US")("divers.stats.waiverChannelFailed")),
      }),
    ).toBeVisible();
  });

  it("names who an email reached", async () => {
    const user = userEvent.setup();
    renderStaff(actions());
    await tap(user, /email/i, { ...NOTHING, sent: ["Priya Sharma"] });
    expect(screen.getByText(/Priya Sharma/)).toBeVisible();
  });

  it("puts a copied link on the clipboard once, and not again when the page refreshes", async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText");
    const { rerender } = renderStaff(actions());
    await tap(user, /link/i, {
      ...NOTHING,
      channel: "link",
      links: [{ name: "Priya Sharma", token: "tok-1", reason: "link_only" }],
    });
    expect(write).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("/waivers/tok-1"));
    expect(screen.getByText(sendCopy.copied)).toBeVisible();
    rerender(actions("Paper again"));
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("leaves a standing toast off once a later tap answers without one", async () => {
    const user = userEvent.setup();
    renderStaff(actions());
    await tap(user, /email/i, { ...NOTHING, sent: ["Priya Sharma"] });
    await tap(user, /text/i, {
      ...NOTHING,
      channel: "sms",
      links: [{ name: "Priya Sharma", token: "tok-1", reason: "failed" }],
    });
    expect(screen.queryByText(/Priya Sharma/)).toBeNull();
  });

  it("asks the desk for a guardian before it hands over a minor's link", async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText");
    const { container } = renderStaff(actions());
    await tap(user, /link/i, {
      ...NOTHING,
      channel: "link",
      links: [{ name: "Leo", token: null, reason: "guardian_check" }],
    });
    expect(screen.getByText(sendCopy.guardianCheck)).toBeVisible();
    expect(container.querySelector('[name="guardianPresent"]')).toHaveValue("yes");
    expect(write).not.toHaveBeenCalled();
  });
});
