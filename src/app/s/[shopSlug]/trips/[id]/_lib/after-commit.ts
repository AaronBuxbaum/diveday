import { sentry } from "@/features/platform/sentry-server";

/**
 * One step that runs after the seats are committed. A throw is reported and swallowed, so the
 * diver reaches the confirmation of a seat that is already theirs instead of an error page that
 * invites a second booking.
 */
export async function afterCommit<T>(step: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    await sentry.captureException(error, { tags: { booking_step: step } });
    return undefined;
  }
}
