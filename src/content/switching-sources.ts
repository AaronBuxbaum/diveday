/**
 * The pages each switching guide cites, by the guide's slug. A citation carries the source's own
 * title, so a reader can find it whatever language the guide is in.
 */
export const SWITCHING_SOURCES = {
  eve: [
    {
      label: "EVE sales module",
      url: "https://evediving.com/page/sales_module",
    },
    {
      label: "EVE courses module",
      url: "https://evediving.com/page/courses_module",
    },
  ],
  diveshop360: [
    {
      label: "DiveShop360 FAQ — the datasets you can export",
      url: "https://diveshop360.com/faq",
    },
    {
      label: "DiveShop360 integrations",
      url: "https://diveshop360.com/integrations",
    },
  ],
  smartwaiver: [
    {
      label: "Smartwaiver participant CSV export",
      url: "https://support.smartwaiver.com/hc/en-us/articles/360056592012-How-do-I-export-my-completed-waiver-data",
    },
    {
      label: "Smartwaiver signed PDF downloads",
      url: "https://support.smartwaiver.com/hc/en-us/articles/360057047891-Can-I-download-copies-of-my-signed-waivers-as-PDFs",
    },
  ],
  fareharbor: [
    {
      label: "FareHarbor Contacts report and download",
      url: "https://help.fareharbor.com/hc/en-us/articles/40898088413595-Contacts-report",
    },
    {
      label: "FareHarbor — booking software for tours & activities",
      url: "https://fareharbor.com/",
    },
    {
      label: "Booking Holdings acquires FareHarbor (2018)",
      url: "https://www.bookingholdings.com/press-releases/booking-holdings-announces-it-has-signed-an-agreement-to-acquire-fareharbor/",
    },
    {
      label: "FareHarbor Distribution Network — for operators",
      url: "https://fareharbor.com/scale/distribution-network/operators/",
    },
    {
      label: "FareHarbor Help — downloading a manifest or report as CSV",
      url: "https://help.fareharbor.com/hc/en-us/articles/40897898334619-How-do-I-download-a-manifest-or-report",
    },
    {
      label: "FareHarbor provider terms",
      url: "https://fareharbor.com/legal/tos-providers/",
    },
  ],
  rezdy: [
    {
      label: "Rezdy customers and main booking contacts",
      url: "https://support.rezdy.com/hc/en-us/articles/19867758531612-Customers-Mutual-Guests",
    },
    {
      label: "Rezdy — booking software for tours & activities",
      url: "https://rezdy.com/booking-software/",
    },
    {
      label: "Rezdy Channel Manager — the reseller marketplace",
      url: "https://rezdy.com/channel-manager/",
    },
    {
      label: "Rezdy pricing — subscription plus a per-booking fee",
      url: "https://rezdy.com/pricing/",
    },
    {
      label: "Rezdy Help — the Sales / Orders report and its CSV export",
      url: "https://support.rezdy.com/hc/en-us/articles/19867797356316-How-To-Use-the-Sales-Orders-Report",
    },
    {
      label: "Rezdy developer docs — the operator-accessible API",
      url: "https://developers.rezdy.com/",
    },
    {
      label: "Rezdy, Checkfront & Regiondo join one group (2023)",
      url: "https://rezdy.com/blog/rezdy-checkfront-regiondo/",
    },
  ],
  peek: [
    {
      label: "Peek Pro rentals, waivers and resource management",
      url: "https://www.peekpro.com/rentals",
    },
    {
      label: "Peek Pro booking and revenue features",
      url: "https://www.peekpro.com/product/grow-revenue",
    },
    {
      label: "Peek customer portal and operator settings",
      url: "https://support.peek.com/hc/en-us/articles/29197460170388-Using-Your-Customer-Portal",
    },
  ],
} satisfies Record<string, { label: string; url: string }[]>;

/** The one competitor whose name is two words. */
export const PEEK_PRO = "Peek Pro";
