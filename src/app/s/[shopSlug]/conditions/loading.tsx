import { ShopPageHeader } from "@/components/ShopPageHeader";
import { Bone, Pending } from "@/components/ui/pending";

/** The report's column: the header, the next-boat band and three dive entries. */
export default function MorningReportLoading() {
  return (
    <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6 sm:py-10">
      <Pending>
        <ShopPageHeader pending titleWidth="w-56" description />
        <Bone className="mb-10 h-24 w-full rounded-xl" />
        {[0, 1, 2].map((row) => (
          <div
            key={row}
            className="grid gap-2 border-t border-border py-6 sm:grid-cols-[5.5rem_1fr]"
          >
            <Bone className="h-4 w-12" />
            <div className="space-y-3">
              <Bone className="h-7 w-48" />
              <Bone className="h-10 w-64 max-w-full" />
            </div>
          </div>
        ))}
      </Pending>
    </main>
  );
}
