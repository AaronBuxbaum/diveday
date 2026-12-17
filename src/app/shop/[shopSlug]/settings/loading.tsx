import { ShopPageHeader } from "@/components/ShopPageHeader";
import { SectionCard } from "@/components/ui/card";
import { Bone, Pending } from "@/components/ui/pending";
import { settingsPaneClass } from "./_components/settings-pane";

/** Panel-shaped skeleton for shop settings (design principle 1). */
export default function SettingsLoading() {
  return (
    // The pane SettingsPage takes — a wider skeleton made every navigation
    // into Settings jump sideways when the real page landed.
    <main className={settingsPaneClass()}>
      <Pending>
        <ShopPageHeader pending eyebrow={false} titleWidth="w-32" description={false} />
        <div className="mt-8 space-y-10">
          {[0, 1, 2].map((i) => (
            <div key={i}>
              <Bone className="mb-3 h-4 w-28" />
              <SectionCard as="div" pending padding="none" className="h-56" />
            </div>
          ))}
        </div>
      </Pending>
    </main>
  );
}
