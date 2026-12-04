import { ShopPageHeader } from "@/components/ShopPageHeader";
import { SectionCard } from "@/components/ui/card";
import { Pending } from "@/components/ui/pending";
import { settingsPaneClass } from "../_components/settings-pane";

/** Card-shaped skeleton for the gallery of diver messages. */
export default function DiverMessagesLoading() {
  return (
    <main className={settingsPaneClass()}>
      <Pending>
        <ShopPageHeader pending titleWidth="w-64" description={false} />
        <div className="space-y-10">
          <SectionCard as="div" pending padding="none" className="h-96" />
          <SectionCard as="div" pending padding="none" className="h-96" />
        </div>
      </Pending>
    </main>
  );
}
