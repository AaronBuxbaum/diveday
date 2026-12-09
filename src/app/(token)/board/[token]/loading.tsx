import { Bone, Pending } from "@/components/ui/pending";

/** The board's navy band and two departure rows, held while the day is read. */
export default function DockBoardLoading() {
  return (
    <div className="boat-mode min-h-dvh">
      <div className="h-32 bg-primary lg:h-40" />
      <Pending>
        <div className="mx-auto max-w-[110rem] space-y-6 px-4 py-8 sm:px-8 lg:px-12">
          {[0, 1].map((row) => (
            <div key={row} className="flex gap-8">
              <Bone className="h-20 w-40 rounded-xl" />
              <div className="flex-1 space-y-3">
                <Bone className="h-10 w-2/3" />
                <Bone className="h-6 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      </Pending>
    </div>
  );
}
