const AUTOMATED_UA =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|chrome-lighthouse|gtmetrix|pingdom|facebookexternalhit|preview|monitor|uptime|curl|wget|python-requests|phantomjs/i;

export function isAutomatedAgent(userAgent: string): boolean {
  return AUTOMATED_UA.test(userAgent);
}

export function looksAutomated(nav: Pick<Navigator, "userAgent" | "webdriver">): boolean {
  return nav.webdriver === true || isAutomatedAgent(nav.userAgent);
}
