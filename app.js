/**
 * Amputee Rehab Tracker: dashboard page
 *
 * Runs in the browser. The person first signs in with Google. The page then
 * sends their Google sign-in token to the Apps Script web app (doPost in
 * backend/Code.gs), which checks the token and the Staff tab and answers with
 * the dashboard numbers. The page fills in the five tiles and the "Patients
 * needing contact" table.
 *
 * What is in this file:
 *   Settings              which clinic's web app to read, the clinic name, the sign-in client ID
 *   startSignIn()         loads Google's sign-in library and shows the sign-in button
 *   loadDashboard()       shows "loading", fetches the data, then shows it or an error
 *   fetchDashboardData()  the network call, with clear error messages
 *   renderDashboard()     puts the numbers and rows on the page
 *   format and helper functions
 *
 * Safety notes:
 *  - Every value from the server is put on the page with textContent, never
 *    innerHTML. A name typed as "<script>..." is shown as plain text and
 *    never runs as code.
 *  - The sign-in token is kept only in this page's memory (the idToken
 *    variable). It is not saved anywhere, so closing or reloading the page
 *    signs the person out of the tracker.
 */
"use strict";

// ---------------------------------------------------------------------------
// 1. Settings for this clinic
// ---------------------------------------------------------------------------
// To point this page at another clinic, change these lines.
const DASHBOARD_URL =
  "https://script.google.com/macros/s/AKfycbykOMc83_OLwWxSQ08WNI5Sa8nCEmotZocJBBR0xF52AyLRUGMXaAb2xNynhrsY3zez5w/exec";
const TENANT_NAME = "Demo Clinic";

// The OAuth client ID from Google Cloud (see backend/DEPLOYMENT.md). It is
// not a secret. It must be the same value as CONFIG.GOOGLE_CLIENT_ID in
// backend/Code.gs. While it is empty, the page explains that sign-in is not
// set up and shows no button.
const GOOGLE_CLIENT_ID = "237809060652-4spqkft3rmqr1raftalebbo6ktlpeap8.apps.googleusercontent.com";

// Google's sign-in library ("Google Identity Services").
const GOOGLE_SIGN_IN_LIBRARY = "https://accounts.google.com/gsi/client";

// Success rate colours, in percent: 80 and up is neutral, 60 to 79 amber,
// below 60 red.
const SUCCESS_RATE_GOOD_FROM = 80;
const SUCCESS_RATE_FAIR_FROM = 60;

// Stop waiting for the web app after 30 seconds. Apps Script can take a few
// seconds to wake up, and it now also asks Google to check the sign-in, so
// this is deliberately generous.
const REQUEST_TIMEOUT_MS = 30000;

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

// ---------------------------------------------------------------------------
// 2. Start up and sign-in
// ---------------------------------------------------------------------------
document.getElementById("tenant-name").textContent = TENANT_NAME;
document.getElementById("retry-button").addEventListener("click", retry);
document.getElementById("sign-out-button").addEventListener("click", signOut);
startSignIn();

/**
 * Loads Google's sign-in library. When it has loaded, shows the
 * "Sign in with Google" button. Nothing happens until the person presses it:
 * no automatic pop-up and no automatic redirect.
 */
function startSignIn() {
  if (!GOOGLE_CLIENT_ID) {
    showError("Sign-in is not set up yet: GOOGLE_CLIENT_ID at the top of app.js is empty.", false);
    return;
  }
  showLoading("Loading Google sign-in...");
  const script = document.createElement("script");
  script.src = GOOGLE_SIGN_IN_LIBRARY;
  script.async = true;
  script.onload = setUpSignInButton;
  script.onerror = () =>
    showError(
      "Google sign-in could not load. Check your internet connection, then try again.",
      true
    );
  document.head.appendChild(script);
}

function setUpSignInButton() {
  google.accounts.id.initialize({
    client_id: GOOGLE_CLIENT_ID,
    callback: handleSignIn,
    auto_select: false, // never sign someone in without them pressing the button
    cancel_on_tap_outside: true,
  });
  // Show the panel first: Google draws the button at the wrong size inside
  // something hidden.
  showSignedOut("");
  google.accounts.id.renderButton(document.getElementById("google-sign-in-button"), {
    type: "standard",
    theme: "outline",
    size: "large",
    text: "signin_with", // the button reads "Sign in with Google"
  });
}

/** Google calls this after the person signs in. response.credential is the ID token. */
function handleSignIn(response) {
  idToken = response.credential;
  loadDashboard();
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
  if (!window.google || !google.accounts) {
    startSignIn();
  } else if (!idToken) {
    showSignedOut("");
  } else {
    loadDashboard();
  }
}

// ---------------------------------------------------------------------------
// 3. Load and show the data
// ---------------------------------------------------------------------------
async function loadDashboard() {
  if (!idToken) {
    showSignedOut("");
    return;
  }
  showLoading("Loading the latest numbers...");
  try {
    const data = await fetchDashboardData();
    renderDashboard(data);
    showAccount(data.signed_in_as);
    document.getElementById("last-updated").textContent =
      "Last updated: " + formatTimestamp(new Date());
    showState("dashboard");
  } catch (err) {
    if (err.code === "auth_required") {
      // Usually the token is more than an hour old. Ask them to sign in again.
      showSignedOut(err.message);
    } else if (err.code === "not_allowed") {
      // A real Google account that is not on the Staff list. Show which
      // account, so they can sign out and pick another.
      showAccount(err.email);
      showError(err.message, false);
    } else {
      showError(err.message, true);
    }
  }
}

/**
 * Gets the dashboard JSON from the web app. Returns the data object when the
 * server says ok, and throws an Error with a message a clinic user can read
 * for anything else. When the server refused the sign-in, the Error also
 * carries the server's code ("auth_required" or "not_allowed") and email.
 *
 * The token travels in the body of a POST. The body is a string and no
 * headers are set, so the browser sends it as plain text and treats it as a
 * "simple request". That matters: anything else (a JSON content type, an
 * Authorization header) makes the browser first send a permission check (a
 * CORS preflight) that Apps Script can't answer. The abort signal only lets
 * us stop waiting; it adds no headers.
 */
async function fetchDashboardData() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(DASHBOARD_URL, {
      method: "POST",
      body: JSON.stringify({ action: "getDashboard", id_token: idToken }),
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
    throw new Error("The server reported a problem: " + reason);
  }
  return data;
}

/** Fills in the five tiles and the overdue table from the server's data. */
function renderDashboard(data) {
  setText("active-count", data.total_active_patients);
  setText("due-soon-count", data.due_soon);
  setText("recently-due-count", countOrNoData(data.recently_due));
  setText("overdue-count", data.overdue_count);
  setText("in-trouble-note", data.in_trouble_count + " in trouble");

  const rate = data.contact_success_rate_30d;
  setText("success-rate", rate === null ? "No data" : rate + "%");
  const rateTile = document.getElementById("success-rate-tile");
  rateTile.classList.remove("tone-neutral", "tone-amber", "tone-red");
  rateTile.classList.add("tone-" + successRateTone(rate));

  renderOverdueTable(data.overdue_patients || []);
}

/**
 * Rebuilds the table body. The rows arrive already sorted by days overdue,
 * most overdue first (backend/Code.gs does the sorting), so they are shown
 * in the order received.
 */
function renderOverdueTable(rows) {
  const table = document.getElementById("overdue-table");
  const emptyMessage = document.getElementById("no-overdue-message");
  const tbody = document.getElementById("overdue-rows");
  tbody.replaceChildren(); // clear rows from any earlier load

  if (rows.length === 0) {
    table.hidden = true;
    emptyMessage.hidden = false;
    return;
  }
  table.hidden = false;
  emptyMessage.hidden = true;

  rows.forEach((row) => {
    const tr = document.createElement("tr");
    tr.appendChild(makeCell("Name", row.full_name));
    tr.appendChild(makeCell("Phone", makePhoneLink(row.primary_phone)));
    tr.appendChild(makeCell("Follow-up type", formatFollowupType(row.followup_type)));
    tr.appendChild(makeCell("Scheduled date", formatDate(row.scheduled_date)));
    tr.appendChild(makeCell("Days overdue", String(row.days_overdue), "numeric"));
    tr.appendChild(makeCell("Tier", makeTierBadge(row.tier)));
    tr.appendChild(makeCell("Assigned practitioner", row.assigned_practitioner || "Not assigned"));
    tbody.appendChild(tr);
  });
}

// ---------------------------------------------------------------------------
// 4. Small builders for the table
// ---------------------------------------------------------------------------
/**
 * One table cell. `content` is text or an element. `label` is the column
 * name; on narrow screens the CSS shows it beside the value, because the
 * column headings are hidden there.
 */
function makeCell(label, content, className) {
  const td = document.createElement("td");
  td.dataset.label = label;
  if (className) td.className = className;
  if (typeof content === "string") {
    td.textContent = content;
  } else {
    td.appendChild(content);
  }
  return td;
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

/** A coloured label: "Overdue" (red) or "In trouble" (dark red). */
function makeTierBadge(tier) {
  const badge = document.createElement("span");
  const inTrouble = tier === "in_trouble";
  badge.className = "badge " + (inTrouble ? "badge-in-trouble" : "badge-overdue");
  badge.textContent = inTrouble ? "In trouble" : "Overdue";
  return badge;
}

// ---------------------------------------------------------------------------
// 5. Formatting helpers
// ---------------------------------------------------------------------------
/**
 * A count from the server, or "No data" when the server sent none. The
 * Recently due count only exists once the updated backend/Code.gs is
 * deployed, so until then its tile says "No data" instead of "undefined".
 */
function countOrNoData(count) {
  return typeof count === "number" ? count : "No data";
}

/** "neutral", "amber" or "red" for the success rate tile. No data is neutral. */
function successRateTone(rate) {
  if (rate === null || rate >= SUCCESS_RATE_GOOD_FROM) return "neutral";
  if (rate >= SUCCESS_RATE_FAIR_FROM) return "amber";
  return "red";
}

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

/** A moment in South African time, for example "17 Dec 2026, 23:55". */
function formatTimestamp(date) {
  return new Intl.DateTimeFormat("en-ZA", {
    timeZone: "Africa/Johannesburg",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

/** Puts a value on the page as plain text. */
function setText(elementId, value) {
  document.getElementById(elementId).textContent = String(value);
}

/** Shows the sign-in panel, with an optional message above the button. */
function showSignedOut(message) {
  idToken = null;
  showAccount(null);
  // Remove patient rows left over from a signed-in view, so nothing
  // personal stays in the page on a shared computer.
  document.getElementById("overdue-rows").replaceChildren();
  const messageElement = document.getElementById("sign-in-message");
  messageElement.textContent = message;
  messageElement.hidden = !message;
  document.getElementById("last-updated").textContent = "Not loaded yet";
  showState("signed-out");
}

/** Shows the loading panel with this message. */
function showLoading(message) {
  document.getElementById("loading-state").textContent = message;
  showState("loading");
}

/**
 * Shows the error panel. canRetry decides whether the "Try again" button is
 * shown; it is hidden when trying again could not help.
 */
function showError(message, canRetry) {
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

/** Shows one of "signed-out", "loading", "error" or "dashboard" and hides the rest. */
function showState(state) {
  document.getElementById("signed-out-state").hidden = state !== "signed-out";
  document.getElementById("loading-state").hidden = state !== "loading";
  document.getElementById("error-state").hidden = state !== "error";
  document.getElementById("dashboard").hidden = state !== "dashboard";
}
