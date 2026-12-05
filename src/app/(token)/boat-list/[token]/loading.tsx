import { Bone, Pending } from "@/components/ui/pending";

/** The toolbar, then one sheet-shaped block: the page that replaces it. */
export default function BoatListLoading() {
  return (
    <Pending as="main" className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8">
      <div className="flex items-center gap-3">
        <Bone className="h-8 w-28" />
        <Bone shape="control" className="ms-auto h-11 w-40" />
      </div>
      <Bone shape="panel" className="h-[28rem] w-full" />
    </Pending>
  );
}
