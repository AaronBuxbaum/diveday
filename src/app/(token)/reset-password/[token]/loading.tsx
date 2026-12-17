import { EntryShell } from "@/components/account/EntryShell";

/** Entry-shell-shaped skeleton for "set a new password" (design principle 1). */
export default function ResetPasswordLoading() {
  return <EntryShell pending wordmark fields={["password", "confirm"]} />;
}
