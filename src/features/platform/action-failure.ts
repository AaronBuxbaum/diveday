import { unstable_rethrow } from "next/navigation";
import { sentry } from "@/features/platform/sentry-server";
import { errorClassToken, errorCodeToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";

export type FailureOptions = {
  readonly severity?: "safety" | "warn";
  readonly shopId?: string;
  readonly tripId?: string;
};

function withoutItsWords(action: string, error: unknown): Error {
  const told = new Error(`${action} failed: ${errorCodeToken(error) ?? errorClassToken(error)}`);
  told.name = errorClassToken(error);
  told.stack = `${told.name}: ${told.message}${framesOf(error)}`;
  return told;
}

function framesOf(error: unknown): string {
  if (!(error instanceof Error) || !error.stack || !error.message) return "";
  const at = error.stack.indexOf(error.message);
  return at === -1 ? "" : error.stack.slice(at + error.message.length);
}

export async function recordActionFailure(
  action: string,
  error: unknown,
  { severity, shopId, tripId }: FailureOptions = {},
): Promise<void> {
  const line = {
    action,
    shopId,
    tripId,
    errorName: errorClassToken(error),
    errorCode: errorCodeToken(error),
  };
  if (severity === "warn") return log("action.failed", "warn", line);
  if (severity === "safety") log("safety_action.failed", "error", line);
  else log("action.failed", "error", line);
  try {
    await sentry.captureException(withoutItsWords(action, error), { tags: { action } });
  } catch (unreported) {
    log("action.failure_unreported", "warn", { action, errorName: errorClassToken(unreported) });
  }
}

export async function answerOrRecord<Answer>(
  action: string,
  work: () => Promise<Answer>,
  otherwise: () => Answer | Promise<Answer>,
  options?: FailureOptions,
): Promise<Answer> {
  try {
    return await work();
  } catch (error) {
    unstable_rethrow(error);
    await recordActionFailure(action, error, options);
    return otherwise();
  }
}

export function recovered<Done, Fallback>(
  named: string | (FailureOptions & { readonly action: string }),
  fallback: Fallback,
  work: () => Promise<Done>,
): Promise<Done | Fallback> {
  const { action, ...options } = typeof named === "string" ? { action: named } : named;
  return answerOrRecord<Done | Fallback>(action, work, () => fallback, options);
}
