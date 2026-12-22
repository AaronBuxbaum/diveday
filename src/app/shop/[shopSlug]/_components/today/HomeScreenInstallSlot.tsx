import { isStaff, type Role } from "@/lib/accounts/authz";
import { HomeScreenInstall } from "./HomeScreenInstall";

/** The manifest is open to all staff. Keep this convenience below every first operational task. */
export function HomeScreenInstallSlot({ roles }: { roles: readonly Role[] }) {
  if (!isStaff(roles)) return null;
  return <HomeScreenInstall />;
}
