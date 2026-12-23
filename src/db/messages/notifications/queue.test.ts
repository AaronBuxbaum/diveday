import { describe, expect, it } from "vitest";
import { notificationSchema } from "@/lib/messages/notifications";
import { sealSecret } from "@/lib/platform/secret-box";
import { linkBearing } from "../notifications.test-support";
import { openQueuedPayload } from "./queue";

describe("openQueuedPayload", () => {
  const key = Buffer.alloc(32, 7);
  const sealed = (value: unknown) => sealSecret(JSON.stringify(value), key);

  it.each(["email_verification", "password_reset_request", "staff_invite"])(
    "opens a sealed %s with its dates as dates",
    (kind) => {
      const message = linkBearing("00000000-0000-4000-8000-00000000a003", kind);
      expect(openQueuedPayload(sealed(message), key)).toEqual(notificationSchema.parse(message));
    },
  );

  it.each([
    ["a kind this build does not know", { kind: "carrier_pigeon", to: "a@example.invalid" }],
    ["a known kind with its fields missing", { kind: "staff_invite" }],
    ["a bare string", "staff_invite"],
    ["null", null],
  ])("refuses %s", (_label, value) => {
    expect(openQueuedPayload(sealed(value), key)).toBeNull();
  });

  it("refuses text that is not JSON", () => {
    expect(openQueuedPayload(sealSecret("{", key), key)).toBeNull();
  });
});
