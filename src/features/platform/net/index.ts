/** net public contract. Internals are imported only within this module. */

export type { ResolvedAddress, ResolveHost } from "./public-address";
export {
  isPrivateAddressError,
  isUnsafeAddress,
  resolveHost,
} from "./public-address";

export { publicOnlyFetch } from "./public-fetch";
