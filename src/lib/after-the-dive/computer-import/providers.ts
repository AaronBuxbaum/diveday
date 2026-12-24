import { COMPUTER_LOGBOOK_PROVIDERS } from "../computer-dive-record";

export type ComputerLogbookProvider = (typeof COMPUTER_LOGBOOK_PROVIDERS)[number];
export type ComputerImportOrigin = { provider: ComputerLogbookProvider; beta: true };

export function isComputerLogbookProvider(value: unknown): value is ComputerLogbookProvider {
  return (
    typeof value === "string" && COMPUTER_LOGBOOK_PROVIDERS.some((provider) => provider === value)
  );
}
