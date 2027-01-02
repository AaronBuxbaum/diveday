import { beforeEach, vi } from "vitest";

import type * as Analytics from "@/lib/platform/analytics";

export const trackEvent = vi.fn<typeof Analytics.trackEvent>(() => {});

vi.mock("@/lib/platform/analytics", async (importOriginal) => ({
  ...(await importOriginal<typeof Analytics>()),
  trackEvent,
}));

beforeEach(() => {
  trackEvent.mockReset();
});
