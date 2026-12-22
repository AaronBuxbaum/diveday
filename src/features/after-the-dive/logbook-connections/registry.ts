import {
  type LogbookProvider,
  type LogbookProviderAdapter,
  LogbookProviderError,
} from "./provider";
import { garminProvider } from "./providers/garmin";
import { suuntoProvider } from "./providers/suunto";

const providers: Record<LogbookProvider, LogbookProviderAdapter> = {
  garmin: garminProvider,
  suunto: suuntoProvider,
};

/** A runtime allowlist as well as a TypeScript union; never route credentials to an arbitrary host. */
export function logbookProvider(provider: unknown): LogbookProviderAdapter {
  if (provider !== "garmin" && provider !== "suunto")
    throw new LogbookProviderError("invalid_input");
  return providers[provider];
}

/**
 * Keys alone cannot establish schemas, paging, download URLs, webhook verification or erasure.
 * A future importer must replace this gate only alongside the approved contract and its tests.
 */
export function requireLogbookDataContract(provider: LogbookProvider): never {
  logbookProvider(provider);
  throw new LogbookProviderError("documentation_required");
}
