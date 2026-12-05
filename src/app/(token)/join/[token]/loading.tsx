import { EntryShell } from "@/components/account/EntryShell";

export default function JoinLoading() {
  return <EntryShell pending wordmark description fields={["fullName", "email"]} />;
}
