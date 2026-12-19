import type * as Sentry from "@sentry/nextjs";
import { beforeEach, vi } from "vitest";

export const SENTRY_TEST_DSN = "https://key@sentry.invalid/1";

export const captureCheckIn = vi.fn<typeof Sentry.captureCheckIn>(() => "check-in-id");
export const captureException = vi.fn<typeof Sentry.captureException>();
export const captureMessage = vi.fn<typeof Sentry.captureMessage>();
export const init = vi.fn<typeof Sentry.init>();
export const captureRouterTransitionStart = vi.fn<typeof Sentry.captureRouterTransitionStart>();

vi.mock("@sentry/nextjs", () => ({
  captureCheckIn,
  captureException,
  captureMessage,
  init,
  captureRouterTransitionStart,
}));

vi.mock("@/features/platform/sentry-dsn", () => ({ SENTRY_DSN: SENTRY_TEST_DSN }));

beforeEach(() => {
  captureCheckIn.mockReset().mockImplementation(() => "check-in-id");
  captureException.mockReset();
  captureMessage.mockReset();
  init.mockReset();
  captureRouterTransitionStart.mockReset();
});
