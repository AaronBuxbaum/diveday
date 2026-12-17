import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { SectionCard } from "@/components/ui/card";
import { Pending } from "@/components/ui/pending";

export default function GearUnitLoading() {
  return (
    <StaffPage width="reading">
      <Pending>
        <ShopPageHeader pending description descriptionWidth="w-64 max-w-full" />
        <div className="mt-8 flex flex-col gap-10">
          {[0, 1, 2].map((i) => (
            <SectionCard key={i} as="div" pending padding="none" className="h-40" />
          ))}
        </div>
      </Pending>
    </StaffPage>
  );
}
