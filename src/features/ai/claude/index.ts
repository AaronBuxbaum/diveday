/** claude public contract. Internals are imported only within this module. */

export type { AssistDarkReason } from "./dark";
export {
  assistDarkReason,
  demoMonthlyCapMicroUsd,
  demoShopMonthlyCapMicroUsd,
  externalHttpDisabled,
  shopMonthlyCapMicroUsd,
} from "./dark";

export { allowedFetchHost, webFetchTool } from "./web-fetch";
