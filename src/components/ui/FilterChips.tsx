import Link from "next/link";
import { FilterChipsScroller } from "@/components/ui/FilterChipsScroller";

/** View links above a filtered list: real URLs, current view by `aria-current`. */
export interface FilterChip {
  key: string;
  href: string;
  active: boolean;
  label: string;
}

export const filterChipClass = (active: boolean) =>
  `inline-flex min-h-11 shrink-0 items-center rounded-full border px-4 text-sm font-medium whitespace-nowrap pressable ${
    active
      ? // Legible on both page and card backgrounds.
        "border-primary bg-primary-tint text-primary"
      : "border-border text-muted hover:bg-surface-sunken hover:text-foreground"
  }`;

export function FilterChips({
  label,
  chips,
  className = "",
  onNavigate,
}: {
  label: string;
  chips: FilterChip[];
  className?: string;
  /** For a client caller with in-flight state to drop before the URL changes. */
  onNavigate?: () => void;
}) {
  const activeChip = chips.find((chip) => chip.active);
  return (
    <nav aria-label={label} className={`${className}`}>
      {/* One horizontally scrolling row on phones, wrapping from `sm`; `FilterChipsScroller` and
          `globals.css` own the scroller's ring clearance and edge fades. */}
      <FilterChipsScroller
        activeKey={activeChip?.key}
        className="chip-scroller flex items-center gap-2 max-sm:-mx-4 max-sm:-my-1.5 max-sm:scroll-px-6 max-sm:overflow-x-auto max-sm:px-4 max-sm:py-1.5 max-sm:[scrollbar-width:none] sm:flex-wrap"
      >
        {chips.map((chip) => (
          <Link
            key={chip.key}
            href={chip.href}
            // A scroll reset would throw the reader to the top on every view change.
            scroll={false}
            onClick={onNavigate}
            aria-current={chip.active ? "true" : undefined}
            className={filterChipClass(chip.active)}
          >
            {chip.label}
          </Link>
        ))}
      </FilterChipsScroller>
    </nav>
  );
}
