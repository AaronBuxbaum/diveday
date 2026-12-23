import { expect, it } from "vitest";
import { parseSesEventData, sesEmailEventFromData } from "./rules";

it.each(["constructor", "toString", "Rendering Failure Of Another Kind"])(
  "ignores an event type SES does not send: %s",
  (eventType) => {
    const data = parseSesEventData(
      JSON.stringify({
        eventType,
        mail: { messageId: "ses-msg-1", timestamp: "2026-08-02T17:00:00.000Z" },
      }),
    );
    expect(data).not.toBeNull();
    expect(sesEmailEventFromData(data, new Date("2026-08-02T18:00:00.000Z"))).toEqual({
      kind: "ignored",
    });
  },
);
