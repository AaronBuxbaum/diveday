import { ShopPageHeader } from "@/components/ShopPageHeader";
import { SectionCard } from "@/components/ui/card";
import { Pending } from "@/components/ui/pending";
import { staffPageClass } from "../../_components/staff-page";

export default function SecurityLoading() {
  return (
    <main className={staffPageClass("reading")}>
      <Pending>
        <ShopPageHeader pending eyebrow={false} titleWidth="w-56" description={false} />
        <div className="space-y-10">
          <SectionCard as="div" pending padding="md" className="h-48" />
          <SectionCard as="div" pending padding="md" className="h-64" />
        </div>
      </Pending>
    </main>
  );
}
