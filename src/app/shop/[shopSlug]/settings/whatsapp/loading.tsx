import { ShopPageHeader } from "@/components/ShopPageHeader";
import { SectionCard } from "@/components/ui/card";
import { Pending } from "@/components/ui/pending";
import { settingsPaneClass } from "../_components/settings-pane";

/** Panel-shaped skeleton for the shop's own WhatsApp sender settings. */
export default function WhatsAppSettingsLoading() {
  return (
    <main className={settingsPaneClass()}>
      <Pending>
        <ShopPageHeader pending titleWidth="w-56" description={false} />
        <div className="space-y-10">
          <SectionCard as="div" pending padding="none" className="h-44" />
          <SectionCard as="div" pending padding="none" className="h-40" />
        </div>
      </Pending>
    </main>
  );
}
