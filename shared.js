/**
 * Amputee Rehab Tracker: code shared by every page
 *
 * Every page loads this file first: the dashboard (index.html with app.js),
 * the patient record page (patient.html with patient.js), the Insights page
 * (insights.html with insights.js) and the Add patient page
 * (new-patient.html with new-patient.js). It holds what the pages do the
 * same way, so it is written once:
 *
 *   Settings              which clinic's web app to read, the clinic name, the sign-in client ID
 *   startPage()           fills in the header, then signs in and calls the page's own load()
 *   signing in and out    Google's button, keeping the sign-in for this tab, Sign out
 *   postToServer()        the network call shared by reading and writing, with clear errors
 *   page states           signed out, loading, error, or the page itself
 *   toasts                showToast() shows one short message at the bottom
 *   info tips             makeInfoTip() builds the small "i" that explains "critical"
 *   date fields           makeDateField(): a dd/mm/yyyy text box with a "Pick date" button
 *   patient dropdowns     PATIENT_CHOICES and fillSelect(), for the patient page and Add patient
 *   small builders and formatting helpers used by both pages
 *
 * How a page uses it: the page's own script calls startPage() once, with
 *   viewId  the id of the element that holds the page itself
 *   load()  fetches and shows the page's data. Called once someone is signed in.
 *   clear() removes the page's patient details from the screen. Called on sign out.
 *
 * Keeping the sign-in while moving between pages:
 * The Google sign-in token is kept in sessionStorage, the browser's storage
 * for one tab. That is what lets someone click a patient on the dashboard
 * and see their record without signing in again. It lasts until the token
 * runs out (Google makes it valid for about an hour), the person presses
 * Sign out, or the tab is closed. It is not shared with other tabs, and the
 * browser deletes it when the tab closes.
 *
 * Safety notes:
 *  - Every value from the server is put on the page with textContent, never
 *    innerHTML. A name typed as "<script>..." is shown as plain text and
 *    never runs as code.
 *  - The token is checked by the server on every request. The page only
 *    reads its expiry time, to know when to ask the person to sign in again.
 */
"use strict";

// ---------------------------------------------------------------------------
// 1. Settings for this clinic
// ---------------------------------------------------------------------------
// To point the pages at another clinic, change these lines.
const WEB_APP_URL =
  "https://script.google.com/macros/s/AKfycbykOMc83_OLwWxSQ08WNI5Sa8nCEmotZocJBBR0xF52AyLRUGMXaAb2xNynhrsY3zez5w/exec";
const TENANT_NAME = "Demo Clinic";

// The OAuth client ID from Google Cloud (see backend/DEPLOYMENT.md). It is
// not a secret. It must be the same value as CONFIG.GOOGLE_CLIENT_ID in
// backend/Code.gs. While it is empty, the pages explain that sign-in is not
// set up and show no button.
const GOOGLE_CLIENT_ID = "237809060652-4spqkft3rmqr1raftalebbo6ktlpeap8.apps.googleusercontent.com";

// Google's sign-in library ("Google Identity Services").
const GOOGLE_SIGN_IN_LIBRARY = "https://accounts.google.com/gsi/client";

// Stop waiting for the web app after 30 seconds. Apps Script can take a few
// seconds to wake up, and it also asks Google to check the sign-in, so this
// is deliberately generous.
const REQUEST_TIMEOUT_MS = 30000;

// How long a toast message stays on screen.
const TOAST_MS = 4000;

// The name the sign-in token is kept under in sessionStorage.
const TOKEN_STORAGE_KEY = "amputee-rehab-tracker.id_token";

// A kept token is not reused in its last 2 minutes, so it cannot run out
// halfway through a request.
const TOKEN_EXPIRY_MARGIN_SECONDS = 120;

// How late a follow-up with no successful contact can be before it counts
// as overdue (more than 7 days) or critical (more than 21 days). The server
// decides which rows are late on the dashboard; the patient page uses the
// same numbers for its badges. They must equal DASHBOARD.OVERDUE_AFTER_DAYS
// and DASHBOARD.CRITICAL_AFTER_DAYS in backend/Code.gs (a test in
// backend/tests/config.test.js checks).
const OVERDUE_AFTER_DAYS = 7;
const CRITICAL_AFTER_DAYS = 21;

// What the small "i" beside the critical count and every Critical badge says.
const CRITICAL_EXPLANATION =
  "More than " +
  CRITICAL_AFTER_DAYS +
  " days past this scheduled check-in, with no successful contact logged for " +
  "it. The Eastern Cape 2026 study found most prosthesis abandonment came from " +
  "poor socket fit and damaged parts, which regular contact can catch early.";

// The line the error panel adds when a Google account is not allowed in.
const NOT_ALLOWED_HINT =
  "If you're a clinic staff member, ask your clinic admin to add your Google account to " +
  "the Staff tab.";

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

// The signed-in person's Google ID token, or null when nobody is signed in.
let idToken = null;

// What the page passed to startPage(): { viewId, load, clear }.
let pageHooks = null;

// Google's library is loaded once, the first time the sign-in button is needed.
let signInLibraryRequested = false;
let signInButtonDrawn = false;

let toastTimer = null;

// The info tips (see makeInfoTip) whose explanation is showing right now.
const shownInfoTips = new Set();
let infoTipCount = 0; // gives each tip's text its own id

// ---------------------------------------------------------------------------
// 2. Starting a page, signing in and out
// ---------------------------------------------------------------------------
/** Called once by each page's own script. See the top of this file. */
function startPage(hooks) {
  pageHooks = hooks;
  document.getElementById("tenant-name").textContent = TENANT_NAME;
  document.getElementById("retry-button").addEventListener("click", retry);
  document.getElementById("sign-out-button").addEventListener("click", signOut);

  if (!GOOGLE_CLIENT_ID) {
    showError(
      "Sign-in is not set up yet: GOOGLE_CLIENT_ID at the top of shared.js is empty.",
      false
    );
    return;
  }
  idToken = readSavedToken();
  if (idToken) {
    pageHooks.load();
  } else {
    showSignedOut("");
  }
}

/**
 * Loads Google's sign-in library (once) and draws the "Sign in with Google"
 * button in the sign-in panel. Nothing happens until the person presses it:
 * no automatic pop-up and no automatic redirect.
 */
function drawSignInButton() {
  if (signInButtonDrawn) return;
  if (window.google && google.accounts) {
    google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: handleSignIn,
      auto_select: false, // never sign someone in without them pressing the button
      cancel_on_tap_outside: true,
    });
    google.accounts.id.renderButton(document.getElementById("google-sign-in-button"), {
      type: "standard",
      theme: "outline",
      size: "large",
      text: "signin_with", // the button reads "Sign in with Google"
    });
    signInButtonDrawn = true;
    return;
  }
  if (signInLibraryRequested) return;
  signInLibraryRequested = true;
  const script = document.createElement("script");
  script.src = GOOGLE_SIGN_IN_LIBRARY;
  script.async = true;
  // Draw the button only if the sign-in panel is still showing.
  script.onload = () => {
    if (!idToken) drawSignInButton();
  };
  script.onerror = () => {
    signInLibraryRequested = false; // so Try again loads it again
    showError(
      "Google sign-in could not load. Check your internet connection, then try again.",
      true
    );
  };
  document.head.appendChild(script);
}

/** Google calls this after the person signs in. response.credential is the ID token. */
function handleSignIn(response) {
  idToken = response.credential;
  saveToken(idToken);
  pageHooks.load();
}

/** Forgets the token and shows the sign-in button again. */
function signOut() {
  if (window.google && google.accounts) {
    // Stops Google picking this account automatically next time.
    google.accounts.id.disableAutoSelect();
  }
  showSignedOut("You have signed out.");
}

/** The error panel's "Try again" button: goes back to whichever step failed. */
function retry() {
  if (idToken) {
    pageHooks.load();
  } else {
    showSignedOut("");
  }
}

/**
 * Shows why a page's data could not load. When the sign-in was refused,
 * the person is asked to sign in again (an old token) or told which account
 * is not on the Staff list. Anything else gets the error panel.
 */
function showLoadError(err) {
  if (err.code === "auth_required") {
    // Usually the token is more than an hour old. Ask them to sign in again.
    showSignedOut(err.message);
  } else if (err.code === "not_allowed") {
    // A real Google account that is not on the Staff list. Say who can let
    // them in, and show which account it was, so they can sign out and pick
    // another.
    showAccount(err.email);
    showError(err.message, false, NOT_ALLOWED_HINT);
  } else {
    showError(err.message, true);
  }
}

/** Keeps the token for this tab only (sessionStorage). */
function saveToken(token) {
  try {
    sessionStorage.setItem(TOKEN_STORAGE_KEY, token);
  } catch {
    // Storage can be switched off in the browser. The person then simply
    // signs in again on each page.
  }
}

/** Removes the kept token. */
function forgetToken() {
  idToken = null;
  try {
    sessionStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Nothing was kept.
  }
}

/**
 * The token kept for this tab, or null when there is none or it is about to
 * run out. A Google ID token has three parts separated by dots. The middle
 * part holds "exp", the moment it runs out in seconds since 1 January 1970.
 */
function readSavedToken() {
  try {
    const token = sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!token) return null;
    const claims = readTokenClaims(token);
    const nowSeconds = Date.now() / 1000;
    if (typeof claims.exp === "number" && claims.exp - TOKEN_EXPIRY_MARGIN_SECONDS > nowSeconds) {
      return token;
    }
  } catch {
    // Missing storage or a damaged token: treat it as not signed in.
  }
  forgetToken();
  return null;
}

/**
 * The details inside a Google ID token ("claims"), such as email and exp.
 * The middle of its three dot-separated parts is JSON written in base64url
 * (base64 with - and _ in place of + and /). Throws when the token is
 * damaged. This only reads the token: the server is what checks it is real.
 */
function readTokenClaims(token) {
  const middle = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(middle));
}

/** The signed-in person's email from their token, or "" when it can't be read. */
function signedInEmailFromToken() {
  try {
    return String(readTokenClaims(idToken).email || "");
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// 3. Talking to the web app
// ---------------------------------------------------------------------------
/**
 * Sends one request to the web app and returns the data object when the
 * server says ok. For anything else it throws an Error with a message a
 * clinic user can read. When the server refused the sign-in, the Error also
 * carries the server's code ("auth_required" or "not_allowed") and email.
 * Other refusals carry the server's code when it sends one (for example
 * "not_found").
 *
 * `body` is the request without the token, for example
 * { action: "getDashboard" }; the token is added here.
 *
 * The token travels in the body of a POST. The body is a string and no
 * headers are set, so the browser sends it as plain text and treats it as a
 * "simple request". That matters: anything else (a JSON content type, an
 * Authorization header) makes the browser first send a permission check (a
 * CORS preflight) that Apps Script can't answer. The abort signal only lets
 * us stop waiting; it adds no headers.
 */
async function postToServer(body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(WEB_APP_URL, {
      method: "POST",
      body: JSON.stringify(Object.assign({}, body, { id_token: idToken })),
      signal: controller.signal,
    });
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error("The server took too long to answer. Please try again in a minute.");
    }
    throw new Error("Could not reach the server. Check your internet connection, then try again.");
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new Error("The server answered with an error (HTTP " + response.status + ").");
  }

  let data;
  try {
    data = await response.json();
  } catch {
    // The error itself is not needed, so the catch has no "(err)".
    // Usually means Google sent a web page (for example a sign-in page)
    // instead of JSON, which happens if the web app's access setting changed.
    throw new Error(
      "The server's answer was not in the expected format. Check that the web app is " +
        "still deployed with access set to Anyone."
    );
  }

  if (!data || data.ok !== true) {
    if (data && (data.code === "auth_required" || data.code === "not_allowed")) {
      const refused = new Error(data.error);
      refused.code = data.code;
      refused.email = data.email;
      throw refused;
    }
    const reason = data && data.error ? data.error : "no reason given";
    const problem = new Error("The server reported a problem: " + reason);
    problem.code = data && data.code;
    problem.serverMessage = reason;
    throw problem;
  }
  return data;
}

// ---------------------------------------------------------------------------
// 4. Page states: only one of signed out, loading, error or the page shows
// ---------------------------------------------------------------------------
/** Shows the sign-in panel, with an optional message above the button. */
function showSignedOut(message) {
  forgetToken();
  showAccount(null);
  // Remove patient details left over from a signed-in view, so nothing
  // personal stays in the page on a shared computer.
  pageHooks.clear();
  hideToast();
  const messageElement = document.getElementById("sign-in-message");
  messageElement.textContent = message;
  messageElement.hidden = !message;
  showState("signed-out");
  drawSignInButton();
}

/** Shows the loading panel with this message. */
function showLoading(message) {
  document.getElementById("loading-message").textContent = message;
  showState("loading");
}

/**
 * Shows the error panel. canRetry decides whether the "Try again" button is
 * shown; it is hidden when trying again could not help. hint, when given, is
 * a line of advice shown under the panel's title, above the message.
 */
function showError(message, canRetry, hint) {
  const hintLine = document.getElementById("error-hint");
  hintLine.textContent = hint || "";
  hintLine.hidden = !hint;
  document.getElementById("error-message").textContent = message;
  const retryButton = document.getElementById("retry-button");
  retryButton.hidden = !canRetry;
  showState("error");
  if (canRetry) retryButton.focus();
}

/** Shows "Signed in as ..." and the Sign out button, or hides them for null. */
function showAccount(email) {
  document.getElementById("account").hidden = !email;
  document.getElementById("account-email").textContent = email ? "Signed in as " + email : "";
}

/** Shows one of "signed-out", "loading", "error" or "ready" (the page itself). */
function showState(state) {
  document.getElementById("signed-out-state").hidden = state !== "signed-out";
  document.getElementById("loading-state").hidden = state !== "loading";
  document.getElementById("error-state").hidden = state !== "error";
  document.getElementById(pageHooks.viewId).hidden = state !== "ready";
}

// ---------------------------------------------------------------------------
// 5. Toast messages
// ---------------------------------------------------------------------------
/**
 * Shows one short message at the bottom of the screen for 4 seconds. A new
 * message replaces the one showing. kind is "success" or "error".
 */
function showToast(message, kind) {
  const toast = document.getElementById("toast");
  clearTimeout(toastTimer);
  toast.textContent = message;
  toast.className = "toast toast-" + kind;
  // An error is read out straight away by screen readers; a success waits
  // politely until they finish what they are reading.
  toast.setAttribute("role", kind === "error" ? "alert" : "status");
  toast.hidden = false;
  toastTimer = setTimeout(hideToast, TOAST_MS);
}

function hideToast() {
  const toast = document.getElementById("toast");
  toast.hidden = true;
  toast.textContent = "";
}

// ---------------------------------------------------------------------------
// 6. Small builders
// ---------------------------------------------------------------------------
/**
 * A small round "i" button with a short explanation (a tooltip) that shows
 * while the mouse is over it, while it has keyboard focus, or after a tap on
 * a phone. Escape, or a tap anywhere else, hides it again (each page calls
 * hideInfoTipsOutside and hideShownInfoTips from its own listeners).
 *
 * The explanation stays on the page all the time, linked to the button with
 * aria-describedby, so a screen reader reads it out with the button; the CSS
 * only hides and shows it for sighted people. The mouse can move from the
 * button onto the explanation without it closing, so it can be read at any
 * zoom (WCAG 1.4.13, content on hover or focus).
 */
function makeInfoTip(label, text) {
  infoTipCount++;
  const tip = document.createElement("span");
  tip.className = "info-tip";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "info-tip-button";
  button.textContent = "i";
  button.setAttribute("aria-label", label);

  const explanation = document.createElement("span");
  explanation.className = "info-tip-text";
  explanation.id = "info-tip-" + infoTipCount;
  explanation.setAttribute("role", "tooltip");
  explanation.textContent = text;
  button.setAttribute("aria-describedby", explanation.id);

  tip.append(button, explanation);
  tip.addEventListener("mouseenter", () => showInfoTip(tip));
  tip.addEventListener("mouseleave", () => {
    if (!tip.contains(document.activeElement)) hideInfoTip(tip);
  });
  button.addEventListener("focus", () => showInfoTip(tip));
  button.addEventListener("blur", () => hideInfoTip(tip));
  button.addEventListener("click", () => showInfoTip(tip)); // a tap on a phone
  return tip;
}

function showInfoTip(tip) {
  tip.classList.add("is-shown");
  shownInfoTips.add(tip);
}

function hideInfoTip(tip) {
  tip.classList.remove("is-shown");
  shownInfoTips.delete(tip);
}

/** Hides every showing info tip that does not hold target (where a tap landed). */
function hideInfoTipsOutside(target) {
  shownInfoTips.forEach((tip) => {
    if (!tip.contains(target)) hideInfoTip(tip);
  });
}

/**
 * Hides every showing info tip. Returns true when one was showing, so the
 * page's Escape key can close a tip first, and only that.
 */
function hideShownInfoTips() {
  if (shownInfoTips.size === 0) return false;
  shownInfoTips.forEach(hideInfoTip);
  return true;
}

/** A "Critical" badge with its "i" explaining what critical means. */
function makeCriticalBadge(badge) {
  const wrapper = document.createElement("span");
  wrapper.className = "status-with-tip";
  wrapper.append(badge, makeInfoTip("What critical means", CRITICAL_EXPLANATION));
  return wrapper;
}

/** A button with room for the loading spinner. */
function makeActionButton(label, style) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "action-button " + style;
  const text = document.createElement("span");
  text.className = "action-label";
  text.textContent = label;
  button.appendChild(text);
  return button;
}

/** Disables the buttons and shows the spinner on the pressed one, or undoes that. */
function setBusy(buttons, pressedButton, busy) {
  buttons.forEach((button) => {
    button.disabled = busy;
  });
  pressedButton.classList.toggle("is-busy", busy);
  if (busy) {
    pressedButton.setAttribute("aria-busy", "true");
  } else {
    pressedButton.removeAttribute("aria-busy");
  }
}

/** A phone number that opens the phone's dialler when tapped. */
function makePhoneLink(phone) {
  if (!phone) return document.createTextNode("No number");
  const link = document.createElement("a");
  // Keep only digits and a leading + so the tel: link is always valid.
  link.href = "tel:" + phone.replace(/[^\d+]/g, "");
  link.textContent = phone;
  return link;
}

/** The address of one patient's record page. The id is a random code with no personal details. */
function patientPageUrl(patientId) {
  return "patient.html?id=" + encodeURIComponent(patientId);
}

/** Puts a value on the page as plain text. */
function setText(elementId, value) {
  document.getElementById(elementId).textContent = String(value);
}

// ---------------------------------------------------------------------------
// 6a. Date fields: dd/mm/yyyy, typed or picked (used by the patient page
//     and the Insights page)
// ---------------------------------------------------------------------------
// A browser's own date box shows dates in the computer's own order, which on
// many South African computers is yyyy/mm/dd. So the page uses a plain text
// box that always reads dd/mm/yyyy, with a "Pick date" button that opens the
// browser's calendar. Picking a day fills the text box. The value sent to
// the server is always YYYY-MM-DD.

/**
 * Builds a date field: a dd/mm/yyyy text box, a "Pick date" button and the
 * browser's calendar, hidden behind the button. Returns
 * { element, input, set(iso), read() } where read() gives
 * { value: "YYYY-MM-DD" or "" } or { error }.
 */
function makeDateField(inputId, errorId, isoValue) {
  const wrapper = document.createElement("div");
  wrapper.className = "date-field";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "input date-text";
  input.id = inputId;
  input.inputMode = "numeric";
  input.placeholder = "dd/mm/yyyy";
  input.autocomplete = "off";
  input.setAttribute("aria-describedby", errorId);
  const pick = makeActionButton("Pick date", "date-pick-button");
  pick.setAttribute("aria-label", "Pick date from a calendar");
  // The calendar box is not for typing or tabbing to: the text box is.
  const native = document.createElement("input");
  native.type = "date";
  native.className = "date-native";
  native.tabIndex = -1;
  native.setAttribute("aria-hidden", "true");
  wrapper.append(input, pick, native);

  pick.addEventListener("click", () => {
    native.value = parseDayMonthYear(input.value) || todayInSouthAfrica();
    // showPicker() opens the browser's calendar. Older browsers lack it, so
    // the text box is then the way in.
    if (typeof native.showPicker === "function") {
      try {
        native.showPicker();
        return;
      } catch {
        // Falls through to the text box.
      }
    }
    input.focus();
  });
  native.addEventListener("change", () => {
    if (native.value) input.value = isoToDayMonthYear(native.value);
    input.focus();
  });

  const field = {
    element: wrapper,
    input,
    set: (iso) => {
      input.value = iso ? isoToDayMonthYear(iso) : "";
    },
    read: () => {
      const typed = input.value.trim();
      if (typed === "") return { value: "" };
      const iso = parseDayMonthYear(typed);
      if (!iso) return { error: "Type the date as dd/mm/yyyy, for example 18/12/2026." };
      return { value: iso };
    },
  };
  field.set(isoValue);
  return field;
}

/** "2026-12-18" becomes "18/12/2026". */
function isoToDayMonthYear(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return match ? match[3] + "/" + match[2] + "/" + match[1] : "";
}

/**
 * "18/12/2026" (or 18-12-2026, 18.12.2026, 8/1/2026) becomes "2026-12-18".
 * Returns "" for anything that is not a real calendar day, for example
 * 31/02/2026, so a typing mistake is caught here and not saved.
 */
function parseDayMonthYear(text) {
  const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(String(text).trim());
  if (!match) return "";
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return "";
  }
  return year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}

// ---------------------------------------------------------------------------
// 6b. Patient dropdowns (used by the patient page and the Add patient page)
// ---------------------------------------------------------------------------
// The amputation levels, for the patient's three amputation fields and a
// device's level. They MUST match AMPUTATION_LEVELS in backend/Code.gs.
const AMPUTATION_LEVELS = [
  "Transfemoral (above knee)",
  "Through knee / Knee disarticulation",
  "Transtibial (below knee)",
  "Syme's / Ankle disarticulation",
  "Hip disarticulation",
  "Hemipelvectomy",
  "Transradial (below elbow)",
  "Transhumeral (above elbow)",
  "Shoulder disarticulation",
  "Other",
  "Not recorded",
];

// The amputation side that has a second level (see second_side_level), and
// the answer for "not known yet".
const BILATERAL = "Bilateral";
const NOT_RECORDED = "Not recorded";

/** A dropdown list whose saved values are their labels: [[text, text], ...]. */
function sameText(values) {
  return values.map((value) => [value, value]);
}

// The dropdown values for the Patients tab. They MUST match PATIENT_CHOICES
// and AMPUTATION_CHOICES in backend/Code.gs (which match the Sheet's own
// dropdowns): the server refuses anything else. Each entry is [value saved
// in the Sheet, label on screen].
const PATIENT_CHOICES = {
  gender: [
    ["female", "Female"],
    ["male", "Male"],
    ["other", "Other"],
    ["prefer not to say", "Prefer not to say"],
  ],
  // The amputation fields (Session 13) save their label as the value, so
  // each entry is the same text twice. See sameText() above.
  amputation_side: sameText(["Left", "Right", BILATERAL, NOT_RECORDED]),
  amputation_level: sameText(AMPUTATION_LEVELS),
  second_side_level: sameText(AMPUTATION_LEVELS),
  amputation_cause: [
    ["diabetes", "Diabetes"],
    ["trauma", "Trauma"],
    ["vascular", "Vascular"],
    ["congenital", "Congenital"],
    ["infection", "Infection"],
    ["cancer", "Cancer"],
    ["other", "Other"],
  ],
  consent_signed: [
    ["yes", "Yes"],
    ["no", "No"],
  ],
  status: [
    ["active", "Active"],
    ["inactive", "Inactive"],
    ["lost_to_follow_up", "Lost to follow-up"],
    ["deceased", "Deceased"],
  ],
};

/**
 * Fills a dropdown. choices is a list of [value, label]. blankLabel, when
 * given, adds a first option with an empty value (for example "Not recorded").
 */
function fillSelect(select, choices, blankLabel) {
  const options = [];
  if (blankLabel) options.push(new Option(blankLabel, ""));
  choices.forEach(([value, label]) => options.push(new Option(label, value)));
  select.replaceChildren(...options);
}

// ---------------------------------------------------------------------------
// 7. Formatting helpers
// ---------------------------------------------------------------------------
/** "week_2" becomes "Week 2", "ad_hoc" becomes "Ad hoc". */
function formatFollowupType(type) {
  if (!type) return "Unknown";
  const words = type.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * "2025-12-21" becomes "21 Dec 2025". The text is split by hand instead of
 * using new Date(), which would read it as midnight UTC and could show the
 * day before in some time zones.
 */
function formatDate(isoDay) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDay || "");
  if (!match) return isoDay || "";
  return Number(match[3]) + " " + MONTH_NAMES[Number(match[2]) - 1] + " " + match[1];
}

/**
 * A moment in South African time, for example "4 Dec 2026, 09:05". The
 * pieces are put together here, because browsers disagree on how en-ZA
 * writes a short date (Chrome gives "04 Dec 2026"), and the page should read
 * the same everywhere and match formatDate above.
 */
function formatTimestamp(date) {
  const parts = {};
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Johannesburg",
    day: "numeric",
    month: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
    .formatToParts(date)
    .forEach((part) => {
      parts[part.type] = part.value;
    });
  const day = Number(parts.day);
  const month = MONTH_NAMES[Number(parts.month) - 1];
  return day + " " + month + " " + parts.year + ", " + parts.hour + ":" + parts.minute;
}

/** "1 day", "3 days". */
function plural(count, word) {
  return count + " " + word + (count === 1 ? "" : "s");
}

/**
 * How many days after fromIsoDay toIsoDay falls (negative when it is before),
 * for two "YYYY-MM-DD" days, or null when either is not a day. Worked out on
 * the calendar dates alone, so a clock change or time zone cannot shift it.
 */
function daysBetween(fromIsoDay, toIsoDay) {
  const toUtc = (iso) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    return match ? Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
  };
  const from = toUtc(fromIsoDay);
  const to = toUtc(toIsoDay);
  if (from === null || to === null) return null;
  return Math.round((to - from) / 86400000);
}

/**
 * Today's date in South Africa as "2026-12-18", whatever the computer's own
 * clock zone is. The en-CA locale writes dates in that order.
 */
function todayInSouthAfrica() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Johannesburg",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
