// Runs inside the agency's lookup page, through chrome.scripting.executeScript,
// so each function here must stand alone: no references outside its own body.
//
// The agencies publish no documentation for their forms, so a field is found
// by what it says about itself (its name, id, placeholder, aria-label and
// label) rather than by a selector that a redesign would silently break. When
// a field the lookup needs cannot be found, nothing is submitted and the app
// falls back to the plain link.

/**
 * Fill and submit an automatic agency lookup. Missing fields and captchas stop
 * the search; signed-in pages are restricted to their own search controls.
 * @param {{firstName: string, lastName: string, birthDate?: string|null, cardNumber?: string|null, email?: string}} query
 * @param {{url: string, fields: string[], dateFormat: string, either?: boolean, signIn?: boolean}} spec
 * @param {string} [signInPath] the source of `SIGN_IN_PATH` (protocol.js)
 * @returns {{ok: true} | {ok: false, missing: string[]}}
 */
function fillAgencyForm(query, spec, signInPath) {
  const PATTERNS = {
    first: /first|given|fname|forename|nombre/i,
    last: /last|family|surname|lname|apellido/i,
    name: /(^|[^a-z])(full ?)?name([^a-z]|$)/i,
    birthDate: /birth|dob|bday|nacimiento/i,
    month: /month|mes/i,
    day: /(^|[^a-z])day([^a-z]|$)|dia|día/i,
    year: /year|año|ano/i,
    number: /number|card|cert|code|c[oó]digo|#/i,
    email: /e-?mail|correo|student/i,
  };
  // Whole words, so "Research" is not a search. A box says it searches with
  // these; a signed-in search's own button may also say check or verify.
  const BOX_SEARCH = /\b(search|find|look ?up|buscar)\b/i;
  // PADI's own DiveChek instructions say its button reads "Run Report".
  const BUTTON_SEARCH =
    /\b(search|find|look ?up|check|chek|divechek|verify|run ?report|buscar|verificar)\b/i;
  const SUBMITS = 'button, input[type="submit"]';
  // A signed-in email box that searches only because its form's button says
  // so must also say whose email it wants: "Email a copy to" is not a search.
  const STUDENT = /\b(student|alumno|estudiante|diver|buceador)\b/i;

  /** Words as a person reads them: "searchFirstName" and "search_first" are two words each. */
  function words(text) {
    return String(text || "")
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[_\-.]+/g, " ");
  }

  function describe(element) {
    const parts = [
      element.getAttribute("name"),
      element.id,
      element.getAttribute("placeholder"),
      element.getAttribute("aria-label"),
    ];
    if (element.labels) for (const label of element.labels) parts.push(label.textContent);
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      for (const id of labelledBy.split(/\s+/)) {
        const label = document.getElementById(id);
        if (label) parts.push(label.textContent);
      }
    }
    return parts.filter(Boolean).join(" ");
  }

  function buttonWords(button) {
    return words(button.textContent || button.value || button.getAttribute("aria-label") || "");
  }

  // NAUI's birth date is read-only to a keyboard: its calendar fills it. A
  // signed-in page's read-only box shows a value and is never typed over.
  function opensADatePicker(element) {
    return spec.signIn !== true && PATTERNS.birthDate.test(describe(element));
  }

  function visible(element) {
    if (element.type === "hidden" || element.disabled) return false;
    if (element.readOnly && !opensADatePicker(element)) return false;
    // On the page as a person sees it: a block hidden around the element
    // hides it too.
    if (typeof element.checkVisibility === "function") {
      return element.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
    }
    for (let at = element; at; at = at.parentElement) {
      const style = window.getComputedStyle(at);
      if (style.display === "none") return false;
      if (at === element && style.visibility === "hidden") return false;
    }
    return window.getComputedStyle(element).visibility !== "hidden";
  }

  /** A button a lookup may press: on the page, and never a reset. */
  function pressable(element) {
    return visible(element) && element.type !== "reset";
  }

  /** A box a lookup could type into: not a button, a tick, a file, a password or an email. */
  function typable(element) {
    return (
      visible(element) &&
      !/^(submit|button|checkbox|radio|file|image|reset|password|email)$/i.test(element.type)
    );
  }

  const signedInPage = spec.signIn === true;

  // A search box says so itself: by its type, a search landmark around it, or
  // its own words.
  function boxSearches(box) {
    return (
      box.type === "search" ||
      Boolean(box.closest('[role="search"]')) ||
      BOX_SEARCH.test(words(describe(box)))
    );
  }

  // A form's button speaks for its boxes only when the form is small: its one
  // submit control says search ("one"), or it says search among others
  // ("all"); either way every box in the form must be one this lookup fills,
  // checked once the boxes are found. A profile form with a Search beside its
  // Save, or a Verify under a Phone box, is neither. A reset is never one.
  function formSearches(form) {
    if (!form) return null;
    const submits = Array.from(form.querySelectorAll(SUBMITS)).filter(
      (button) => visible(button) && button.type !== "reset",
    );
    const searching = submits.filter((button) => BUTTON_SEARCH.test(buttonWords(button)));
    if (searching.length === 0) return null;
    return submits.length === 1 ? "one" : "all";
  }

  function searches(box) {
    return boxSearches(box) || formSearches(box.form) !== null;
  }

  /** @type {NodeListOf<HTMLInputElement | HTMLSelectElement>} */
  const drawn = document.querySelectorAll("input, select");
  const controls = Array.from(drawn).filter(
    (element) =>
      typable(element) &&
      // Behind a sign-in, a diver's details go only into a search.
      (!signedInPage || searches(element)),
  );
  // An email box is only ever filled with the student's email, never a name.
  const emailBoxes = Array.from(document.querySelectorAll("input")).filter(
    (element) =>
      visible(element) &&
      (element.type === "email" ||
        ((element.type === "text" || element.type === "search") &&
          PATTERNS.email.test(describe(element)))),
  );

  function find(pattern, except) {
    return controls.find((element) => !except.includes(element) && pattern.test(describe(element)));
  }

  function setValue(element, value) {
    const proto =
      element.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function optionValue(element, wanted) {
    const options = Array.from(element.options);
    const match = options.find(
      (option) =>
        wanted.some((value) => option.value === value) ||
        wanted.some((value) => option.textContent.trim().toLowerCase() === value.toLowerCase()),
    );
    return match ? match.value : null;
  }

  function formatDate(iso, format) {
    const [year, month, day] = iso.split("-");
    return format.replace("YYYY", year).replace("MM", month).replace("DD", day);
  }

  // A sign-in page is never filled: typing a diver's details into an agency's
  // sign-in form would be an attempt to sign in as them. The staffer signs in
  // themselves, and the check falls back to the link until they have.
  const asksForPassword = Array.from(document.querySelectorAll('input[type="password"]')).some(
    visible,
  );
  if (asksForPassword) return { ok: false, missing: ["signedIn"] };
  // A student's email goes only into a search, never a page that signs in,
  // signs up or manages an account, whose first box may also ask for an email.
  const typesEmail = Array.isArray(spec.fields) && spec.fields.includes("email");
  if (typesEmail || signedInPage) {
    // No address rule to hold the page to is no page to type on.
    if (typeof signInPath !== "string" || signInPath.length === 0) {
      return { ok: false, missing: ["signedIn"] };
    }
    if (new RegExp(signInPath, "i").test(location.pathname)) {
      return { ok: false, missing: ["signedIn"] };
    }
  }
  // A signed-in lookup that opens a page of its own (DiveChek) is filled on
  // that page only, never on another of the site's pages it was sent to.
  if (signedInPage) {
    const trim = (path) => path.replace(/\/+$/, "").toLowerCase();
    let wanted = "";
    try {
      wanted = trim(new URL(spec.url).pathname);
    } catch {
      return { ok: false, missing: ["page"] };
    }
    if (wanted !== "" && trim(location.pathname) !== wanted) {
      return { ok: false, missing: ["page"] };
    }
  }
  // A sign-in that asks for the email first and the password on the next
  // step: an email box that is not a search, on a signed-in page.
  if (
    signedInPage &&
    Array.from(document.querySelectorAll('input[type="email"]')).some(
      (box) => visible(box) && !searches(box),
    )
  ) {
    return { ok: false, missing: ["signedIn"] };
  }
  // No box to type into anywhere yet: the page has not drawn its form.
  if (
    !Array.from(document.querySelectorAll("input, select")).some(typable) &&
    emailBoxes.length === 0
  ) {
    return { ok: false, missing: ["form"] };
  }

  // What will be typed where, decided before anything is typed.
  const plan = [];
  const used = () => plan.map((entry) => entry.box);
  const missing = [];

  function planName() {
    const first = find(PATTERNS.first, used());
    const last = first ? find(PATTERNS.last, [...used(), first]) : null;
    if (first && last) {
      plan.push({ box: first, value: query.firstName }, { box: last, value: query.lastName });
      return true;
    }
    const whole = find(PATTERNS.name, used());
    if (whole) {
      plan.push({ box: whole, value: `${query.firstName} ${query.lastName}` });
      return true;
    }
    return false;
  }

  function planBirthDate() {
    if (!query.birthDate) return false;
    const single = find(PATTERNS.birthDate, used());
    if (single && single.tagName === "INPUT") {
      plan.push({
        box: single,
        value:
          single.type === "date" ? query.birthDate : formatDate(query.birthDate, spec.dateFormat),
      });
      return true;
    }
    const [year, month, day] = query.birthDate.split("-");
    const monthBox = find(PATTERNS.month, used());
    const dayBox = find(PATTERNS.day, [...used(), monthBox]);
    const yearBox = find(PATTERNS.year, [...used(), monthBox, dayBox]);
    if (!monthBox || !dayBox || !yearBox) return false;
    const monthNames = [
      "january",
      "february",
      "march",
      "april",
      "may",
      "june",
      "july",
      "august",
      "september",
      "october",
      "november",
      "december",
    ];
    const monthName = monthNames[Number(month) - 1];
    function value(box, typed, options) {
      return box.tagName === "SELECT" ? optionValue(box, options) : typed;
    }
    const entries = [
      {
        box: monthBox,
        value: value(monthBox, month, [
          month,
          String(Number(month)),
          monthName,
          monthName.slice(0, 3),
        ]),
      },
      { box: dayBox, value: value(dayBox, day, [day, String(Number(day))]) },
      { box: yearBox, value: value(yearBox, year, [year]) },
    ];
    if (entries.some((entry) => entry.value === null)) return false;
    plan.push(...entries);
    return true;
  }

  function planNumber() {
    if (!query.cardNumber) return false;
    const box = find(PATTERNS.number, used());
    if (box?.tagName !== "INPUT") return false;
    plan.push({ box, value: query.cardNumber });
    return true;
  }

  function planEmail() {
    if (!query.email) return false;
    const box = emailBoxes.find(
      (element) =>
        !used().includes(element) &&
        searches(element) &&
        (!signedInPage || boxSearches(element) || STUDENT.test(words(describe(element)))),
    );
    if (!box) return false;
    plan.push({ box, value: query.email });
    return true;
  }

  const planners = {
    name: planName,
    birthDate: planBirthDate,
    number: planNumber,
    email: planEmail,
  };
  if (spec.either) {
    // CMAS: the code alone when there is one, or names and birth date.
    const byNumber = Boolean(query.cardNumber) && planNumber();
    if (!byNumber) {
      if (!planName()) missing.push("name");
      if (!planBirthDate()) missing.push("birthDate");
    }
  } else {
    for (const field of spec.fields) if (!planners[field]()) missing.push(field);
  }
  if (missing.length > 0 || plan.length === 0) return { ok: false, missing };

  const boxes = used();
  const form = boxes[0].form;
  /** @type {HTMLButtonElement | HTMLInputElement | null} */
  let button = null;
  if (signedInPage) {
    // Every box in one search. A box that searches only because its form's
    // button says so is in a form whose every box this lookup fills.
    if (boxes.some((box) => box.form !== form)) return { ok: false, missing: ["submit"] };
    if (!boxes.every(boxSearches) && formSearches(form) !== null) {
      const others = Array.from(form.querySelectorAll("input, select")).filter(
        (element) => typable(element) && !boxes.includes(element),
      );
      if (others.length > 0) return { ok: false, missing: spec.fields.slice() };
    }
    // Only the search's own button: never another of the signed-in page's
    // buttons, whatever it says, and never a bare submit of the form.
    button = form
      ? Array.from(form.querySelectorAll(SUBMITS)).find(
          (element) =>
            visible(element) &&
            element.type !== "reset" &&
            BUTTON_SEARCH.test(buttonWords(element)),
        ) || null
      : Array.from(
          (boxes[0].closest('[role="search"]') || document.createElement("div")).querySelectorAll(
            SUBMITS,
          ),
        ).find(visible) || null;
    if (!button) return { ok: false, missing: ["submit"] };
  } else if (spec.either) {
    // CMAS: one page, two searches, each with its own button ("Search by code"
    // under the code, "Manual Search" under the names and birth date), in one
    // form or none. The search performed is the first search button after its
    // last box, in the nearest block around that box that has one.
    const last = boxes[boxes.length - 1];
    for (let around = last.parentElement; around && !button; around = around.parentElement) {
      button =
        Array.from(around.querySelectorAll(SUBMITS)).find(
          (element) =>
            pressable(element) &&
            BUTTON_SEARCH.test(buttonWords(element)) &&
            Boolean(last.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING),
        ) || null;
    }
    if (!button) return { ok: false, missing: ["submit"] };
  } else {
    // The form's search-worded button first, else its first submit; never a
    // reset, and never a wordless type="button" (a date picker's toggle).
    /** @type {NodeListOf<HTMLButtonElement | HTMLInputElement>} */
    const pageButtons = document.querySelectorAll(SUBMITS);
    const formButtons = form ? Array.from(form.querySelectorAll(SUBMITS)).filter(pressable) : [];
    button =
      formButtons.find((element) => BUTTON_SEARCH.test(buttonWords(element))) ||
      formButtons.find((element) => element.type === "submit") ||
      Array.from(pageButtons).find(
        (element) =>
          pressable(element) &&
          /search|find|verify|check|submit|buscar|verificar/i.test(
            element.textContent || element.value || "",
          ),
      ) ||
      null;
    if (!button && !form) return { ok: false, missing: ["submit"] };
  }

  // The lookup's own form, or the nearest block holding its boxes and button.
  let scope = form;
  for (let around = boxes[0].parentElement; !scope && around; around = around.parentElement) {
    if (boxes.every((box) => around.contains(box)) && (!button || around.contains(button))) {
      scope = around;
    }
  }
  // A captcha box drawn in that form (shape.js reads one the same way):
  // outside reCAPTCHA's badge and any invisible widget. Nothing is typed.
  const asksIfHuman = Array.from(
    (scope || document).querySelectorAll(
      'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"]',
    ),
  ).some(
    (frame) =>
      visible(frame) &&
      !frame.closest(".grecaptcha-badge, [data-size='invisible']") &&
      !/[?&]size=invisible/.test(frame.getAttribute("src") || ""),
  );
  if (asksIfHuman) return { ok: false, missing: ["captcha"] };

  for (const entry of plan) setValue(entry.box, entry.value);
  // CMAS's page holds both its searches in one form, and refuses a search by
  // code whose untouched birth date still reads "Select date".
  if (spec.either && form) {
    for (const box of form.querySelectorAll('input[type="text"]')) {
      if (typable(box) && !boxes.includes(box)) setValue(box, "");
    }
  }
  if (button) {
    button.click();
  } else {
    form.requestSubmit();
  }
  return { ok: true };
}

/**
 * Whether the page asks to sign in: a password box on it, or an address that
 * signs in, signs up or manages an account (`signInPath`, from protocol.js).
 * A searched page behind the shop's sign-in that does is a lapsed session,
 * never a result.
 * @param {string} signInPath
 */
function pageAsksToSignIn(signInPath) {
  if (typeof signInPath !== "string" || signInPath.length === 0) return true;
  if (new RegExp(signInPath, "i").test(location.pathname)) return true;
  /** @type {NodeListOf<HTMLInputElement>} */
  const passwords = document.querySelectorAll('input[type="password"]');
  return Array.from(passwords).some((box) => {
    if (box.disabled) return false;
    if (typeof box.checkVisibility === "function") {
      return box.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
    }
    /** @type {HTMLElement | null} */
    let at = box;
    for (; at; at = at.parentElement) {
      if (window.getComputedStyle(at).display === "none") return false;
    }
    return window.getComputedStyle(box).visibility !== "hidden";
  });
}

/** The page's text as a person would read it, one block per line. */
function readAgencyPage() {
  return document.body ? document.body.innerText : "";
}

globalThis.DiveDayCertCheck = Object.assign(globalThis.DiveDayCertCheck || {}, {
  fillAgencyForm,
  readAgencyPage,
  pageAsksToSignIn,
});
