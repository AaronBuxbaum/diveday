/** What the fake agency pages answer, and what reached them. */
export type AgencyPages = {
  /** SSI's terms gate, or a redesigned page with no expected form. */
  ssiForm: "as-is" | "renamed";
  mySsi: "signed-out" | "signed-in";
  /** Include additional cards in the PADI result. */
  padiListsMore: boolean;
  /**
   * DiveChek, on pro.padi.com. Signed out: it shows its sign-in form, or sends
   * the tab to PADI's sign-in host. Signed in: it sends the tab on to the same
   * page on pros.padi.com, PADI's other Pros' Site host, which answers with
   * DiveChek's form and its "Run Report" button. Expiring on search: the form
   * shows, and the search is answered with the sign-in form.
   */
  padi: "sign-in-form" | "sign-in-redirect" | "signed-in-on-pros" | "expires-on-search";
  /** The card number DiveChek's result row shows. */
  padiCardNumber: string;
  /**
   * The lines NAUI's, SDI's, GUE's and CMAS's stand-in result pages show
   * after a search, whatever was typed: the record the test expects found.
   */
  record: string[];
  /** Every request a fake agency page received, as `METHOD url`. */
  requests: string[];
  /** Anything typed into the PADI sign-in form, by box name. */
  typedIntoSignIn: string[];
  /**
   * When each agency request and agency tab event happened, redacted: host, path and the
   * query's keys, never a value (#2878). Attached with the worker's phases when a test fails.
   */
  ledger: [number, string][];
};

export function html(title: string, body: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>${body}</body></html>`;
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char] ?? "",
  );
}

export const PADI_STUDENTS = `<!doctype html><title>Students</title><h1>Student Roster</h1>
  <label>Search students <input id="search"></label>
  <button type="button" onclick="document.querySelector('dialog').showModal()">Add Student</button>
  <dialog><form action="/smp/added">
    <label>First Name <input name="first" id="first"></label>
    <label>Last Name <input name="last" id="last"></label>
    <label>Date of Birth <input name="dob" id="dob" placeholder="MM/DD/YYYY"></label>
    <label>Email <input name="mail" id="mail" type="email"></label>
    <button>Save</button>
  </form></dialog>`;

const MYSSI_SIGN_IN = html(
  "my.DiveSSI.com",
  `<h1>Login</h1><form action="/login/login"><label>Username <input name="username"></label>
  <label>Password <input name="password" type="password"></label><button>Login</button></form>`,
);

const MYSSI_STUDENTS = html(
  "my.DiveSSI.com",
  `<h1>My divers</h1><label>Search <input id="search"></label>
  <button type="button" onclick="document.querySelector('dialog').showModal()">Add Student</button>
  <dialog><form action="/mydivers/added">
    <label>First Name <input name="firstname" id="first"></label>
    <label>Last Name <input name="lastname" id="last"></label>
    <label>Birthday <input name="dob" id="dob" placeholder="YYYY-MM-DD"></label>
    <label>Email <input name="email" id="mail" type="email"></label>
    <label>Phone <input name="phone" id="phone"></label>
    <button>Save</button>
  </form></dialog>`,
);

export function mySsiPage(path: string, state: AgencyPages["mySsi"]): string | null {
  if (path !== "/mydivers") return null;
  return state === "signed-in" ? MYSSI_STUDENTS : MYSSI_SIGN_IN;
}

/** SSI's public lookup hides its form until the staffer accepts its terms. */
export function ssiPage(form: AgencyPages["ssiForm"]): string {
  if (form === "renamed") return html("Online Diver Check", "<h1>Lookup changed</h1>");
  return html(
    "Online Diver Check",
    `<style>#show_diver_check.out { display: none }</style>
    <h1>Online Diver Check</h1>
    <form method="get" action="/online_diver_check">
      <label>Accept terms <input type="checkbox" name="accept_tou"></label>
      <div id="show_diver_check" class="collapse out">
        <label>First Name <input name="firstname" id="firstname"></label>
        <label>Last Name <input name="lastname" id="lastname"></label>
        <label>SSI Master ID <input type="number" id="verify-mid"></label>
        <label>Birthday <input name="dob" id="dob" placeholder="YYYY-MM-DD"></label>
        <button type="submit">Submit Search</button>
      </div>
    </form>
    <script>document.querySelector('[name=accept_tou]').addEventListener('change', () => document.querySelector('#show_diver_check').classList.remove('out'));</script>`,
  );
}

/**
 * The PADI Pros' Site's sign-in, where DiveChek sends a signed-out staffer.
 * Any box typed into reports itself, so the spec can say nothing was.
 */
export const PADI_SIGN_IN = html(
  "Sign in | PADI Pros",
  `<h1>Sign in to the PADI Pros’ Site</h1>
  <form method="post" action="/divechek">
    <label>Email <input type="email" name="email"></label>
    <label>Password <input type="password" name="password"></label>
    <button type="submit">Sign in</button>
  </form>
  <script>
    for (const box of document.querySelectorAll("input")) {
      box.addEventListener("input", () =>
        fetch("/__typed?box=" + encodeURIComponent(box.name), { method: "POST" }),
      );
    }
  </script>`,
);

/**
 * DiveChek signed in: its form, then the one diver's record. PADI's own
 * instructions name the button "Run Report".
 */
export function divechekPage(url: URL, cardNumber: string, listsMore: boolean): string {
  const first = url.searchParams.get("first_name");
  const last = url.searchParams.get("last_name");
  const born = url.searchParams.get("dob");
  if (first === null || last === null || born === null) {
    return html(
      "DiveChek | PADI Pros",
      `<h1>DiveChek</h1>
      <form method="get" action="/divechek">
        <label>First Name <input name="first_name"></label>
        <label>Last Name <input name="last_name"></label>
        <label>Date of Birth <input name="dob"></label>
        <button type="submit">Run Report</button>
      </form>`,
    );
  }
  return html(
    "DiveChek | PADI Pros",
    `<h1>DiveChek</h1>
    <p>1 diver found</p>
    <p>${escapeHtml(first)} ${escapeHtml(last)}</p>
    <p>Date of Birth: ${escapeHtml(born)}</p>
    <p>Open Water Diver 06/15/2015 ${escapeHtml(cardNumber)}</p>
    ${listsMore ? "<p>Enriched Air Diver · Deep Diver</p>" : ""}`,
  );
}

/** Where each automatic agency's lookup lives (`extension/agencies.js`), and the boxes its form asks for. */
export const LOOKUPS: Record<string, { path: string; boxes: "name" | "number" | "either" }> = {
  "www.naui.org": { path: "/services/verify-diver-certification/", boxes: "name" },
  "www.tdisdi.com": { path: "/cert-search/", boxes: "name" },
  "www.gue.com": { path: "/verifycard", boxes: "number" },
  "portal.cmas.org": { path: "/certifications", boxes: "either" },
};

/**
 * An automatic agency's lookup: its form, then, once searched, a result page
 * with the record the test set. CMAS's one page holds two searches, each with
 * its own button, as its portal does.
 */
export function lookupPage(
  url: URL,
  boxes: "name" | "number" | "either",
  record: string[],
): string {
  if (url.search !== "") {
    const lines = record.map((line) => `<p>${escapeHtml(line)}</p>`).join("");
    return html("Certification search", `<h1>Certification search</h1><p>1 result</p>${lines}`);
  }
  const box = (name: string, label: string) => `<label>${label} <input name="${name}"></label>`;
  const names = `${box("first_name", "First name")}${box("last_name", "Last name")}${box("birth_date", "Date of birth")}`;
  const fields =
    boxes === "either"
      ? `<div>${box("card_number", "CMAS code")}<button type="submit">Search by code</button></div>
         <div>${names}<button type="submit">Manual Search</button></div>`
      : `${boxes === "number" ? box("card_number", "Card number") : names}<button type="submit">Search</button>`;
  return html(
    "Certification search",
    `<h1>Certification search</h1><form method="get" action="${url.pathname}">${fields}</form>`,
  );
}

/**
 * The PADI Pros' Site's home, signed in: its student search, then one table
 * row of the cells the test set. The eLearning check reads it in the
 * staffer's own browser.
 */
export function padiStudentsPage(url: URL, record: string[]): string {
  if (url.search === "") {
    return html(
      "PADI Pros",
      `<h1>Students</h1>
      <form method="get" action="/">
        <label>Student email <input name="student_email"></label>
        <button type="submit">Search</button>
      </form>`,
    );
  }
  return html(
    "PADI Pros",
    `<h1>Students</h1><table><tr><th>Student</th><th>Email</th><th>Course</th><th>Status</th></tr>
    <tr>${record.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr></table>`,
  );
}
