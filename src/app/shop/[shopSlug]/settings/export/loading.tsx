import { ShopPageHeader } from "@/components/ShopPageHeader";
import { SectionCard } from "@/components/ui/card";
import { Bone, Pending } from "@/components/ui/pending";
import { settingsPaneClass } from "../_components/settings-pane";

/**
 * Header, the bundle's (collapsed) summary card and the crew-sheet card, so the route never blocks
 * blank.
 */
export default function Loading() {
  return (
    <main className={settingsPaneClass()}>
      <Pending>
        <ShopPageHeader pending titleWidth="w-56" description={false} actions />
        <div className="space-y-10">
          <SectionCard as="div" pending padding="lg">
            <Bone className="h-5 w-44" />
            <Bone className="mt-2 h-4 w-56" />
          </SectionCard>
          <SectionCard as="div" pending padding="lg">
            <Bone className="h-5 w-44" />
            <Bone shape="control" className="mt-4 h-11 w-56" />
          </SectionCard>
        </div>
      </Pending>
    </main>
  );
}
