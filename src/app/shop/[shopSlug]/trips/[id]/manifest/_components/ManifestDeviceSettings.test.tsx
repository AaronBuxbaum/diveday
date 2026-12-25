// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "./diver-roll-call.test-support";
import { ManifestDeviceSettings } from "./ManifestDeviceSettings";

vi.mock("../../../../push-device-actions", () => ({
  subscribePushAction: vi.fn(),
  unsubscribePushAction: vi.fn(),
  isPushSubscribedAction: vi.fn(),
  isPushUsedElsewhereAction: vi.fn(),
}));

afterEach(cleanup);

describe("ManifestDeviceSettings", () => {
  it("renders the device group's grid without a stray inset", () => {
    const { container } = render(
      <ManifestDeviceSettings t={t} locale="en-US" timeZone="America/New_York" />,
    );
    expect(container.firstElementChild?.className).toContain("grid gap-5");
  });
});
