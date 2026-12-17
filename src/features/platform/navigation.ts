import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { noticeUrl } from "@/lib/platform/staff-notices";

/** Mutate then navigate: a bare `redirect()` can serve the destination's stale RSC segment, so mark `path` stale first. `path` is a pathname (`revalidatePath` keys on it); `to` defaults to it. Never returns. */
export function revalidateAndRedirect(path: string, to: string = path): never {
  revalidatePath(path);
  redirect(to);
}

/** A code the page has no words for is a compile error. Written out because TypeScript narrows on a `never` call only with an explicit callee type. */
export type NoticeRedirect<Code extends string> = (
  path: string,
  notice: Code,
  extra?: Record<string, string | number | undefined>,
) => never;

export function revalidateWithNotice<Code extends string>(
  path: string,
  notice: Code,
  extra?: Record<string, string | number | undefined>,
): never {
  const code: string = notice;
  revalidateAndRedirect(path, noticeUrl(path, code, extra));
}
