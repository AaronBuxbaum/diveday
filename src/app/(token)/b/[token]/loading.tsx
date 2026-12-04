import { EntryShell } from "@/components/account/EntryShell";

/** The one-question shell every branch of a boat tag lands in, or leaves from. */
export default function BoatTagLoading() {
  return <EntryShell pending wordmark panel={false} footnote={false} />;
}
