import { usePathname } from "next/navigation";

export function useRoutePath(): string | null {
  return usePathname();
}
