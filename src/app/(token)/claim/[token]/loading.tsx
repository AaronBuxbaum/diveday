import { SkeletonLineBars } from "@/components/ShopPageHeader";
import { THREAD_MEASURE_CLASS } from "@/components/thread/ThreadShell";
import { Bone, Pending } from "@/components/ui/pending";

/**
 * Body-shaped skeleton for /claim (design principle 1) — the token lookup has no loading state of
 * its own to show, and this page is opened from a chat message on a phone more often than anywhere
 * else.
 */
export default function ClaimLoading() {
  return (
    <main className={THREAD_MEASURE_CLASS}>
      <Pending>
        <Bone className="h-4 w-32" />
        <div className="mt-2">
          <SkeletonLineBars lines={{ base: 3, sm: 2 }} height="h-9" width="w-full max-w-md" />
        </div>
        <Bone className="mt-1 h-6 w-64 max-w-full" />
        <div className="mt-8 h-64 rounded-panel border border-border bg-surface shadow-bed" />
      </Pending>
    </main>
  );
}
