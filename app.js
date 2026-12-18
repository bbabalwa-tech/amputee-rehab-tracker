/**
 * Amputee Rehab Tracker: dashboard page
 *
 * Runs in the browser. The person first signs in with Google. The page then
 * sends their Google sign-in token to the Apps Script web app (doPost in
 * backend/Code.gs), which checks the token and the Staff tab and answers with
 * the dashboard numbers and lists. The page fills in the five tiles and the
 * "Patients needing contact" table. The table lists every follow-up that is
 * late, then every follow-up due in the next 7 days:
 *   more than 7 days late   badge "Overdue" (red) or "In trouble" (dark red)
 *   1 to 7 days late        badge "Recently due" (amber)
 *   due today to 7 days on  badge "Due soon" (blue)
 * The due soon rows are there so a call can be logged on or before its date,
 * which is what lets a clinic aim for no late calls at all.
 *
 * What the person can do on the page:
 *   - press a tile to see the patients behind that number (the detail panel)
 *   - search the table by name, phone or practitioner, and filter it by
 *     practitioner
 *   - log a call from a table row: the row's "Log call" button opens a small
 *     "Did you reach them?" question inside the row, with Reached, Partly,
 *     No answer and Cancel. An answer saves a follow-up row through the
 *     addFollowup action. It works the same on a row that is not due yet:
 *     "Reached" closes that follow-up, so it never turns late.
 *
 * What is in this file:
 *   Settings              which clinic's web app to read, the clinic name, the sign-in client ID
 *   startSignIn()         loads Google's sign-in library and shows the sign-in button
 *   loadDashboard()       shows "loading", fetches the data, then shows it or an error
 *   postToServer()        the network call shared by reading and writing, with clear errors
 *   renderDashboard()     puts the numbers and rows on the page
 *   search and filter     applyFilters() hides table rows that don't match
 *   detail panel          togglePanel() opens and closes the list under the tiles
 *   logging a call        openCallPrompt() asks the question, saveCall() saves the answer
 *   toasts                showToast() shows one short message at the bottom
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

// Wait this long after the last key press before filtering the table, so the
// rows don't flicker while someone is still typing.
const SEARCH_DELAY_MS = 150;

// How long a toast message stays on screen.
const TOAST_MS = 4000;

// How long a row takes to fade out after a successful call. Matches the
// transition time on .row-leaving in style.css.
const ROW_FADE_MS = 300;

// The answers to "Did you reach them?", in the order they appear (and the
// order the Tab key moves through them). `result` is the value saved in the
// Followups tab's contact_successful column, one of the three the Sheet's
// dropdown allows. `saved` is the toast after a successful save.
const CALL_ANSWERS = [
  {
    label: "Reached",
    result: "yes",
    saved: (name) => "Saved: " + name + " was reached.",
  },
  {
    label: "Partly",
    result: "partial",
    saved: (name) =>
      "Saved: " + name + " was partly reached. They stay on the list until they are reached.",
  },
  {
    label: "No answer",
    result: "no",
    saved: (name) =>
      "Saved: no answer from " + name + ". They stay on the list until they are reached.",
  },
];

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

// The label and colour for each status in the table. The class names match
// the .badge-... rules in style.css.
const STATUS_BADGES = {
  in_trouble: { label: "In trouble", className: "badge-in-trouble" }, // dark red, more than 21 days late
  overdue: { label: "Overdue", className: "badge-overdue" }, // red, 8 to 21 days late
  recently_due: { label: "Recently due", className: "badge-recently-due" }, // amber, 1 to 7 days late
  due_soon: { label: "Due soon", className: "badge-due-soon" }, // calm blue, due today to 7 days ahead
};

// The signed-in person's Google ID token, or null when nobody is signed in.
let idToken = null;

// The last dashboard answer from the server, used by the detail panel and the
// practitioner filter. null when nothing is loaded.
let dashboardData = null;

// Which tile's detail panel is open ("due-soon", "recently-due", "overdue",
// "success-rate"), or null when it is closed.
let openPanel = null;

// The "Did you reach them?" question that is open, or null. Only one can be
// open at a time. Its fields:
//   key          which row it belongs to (the row's data-key)
//   row          that row's data from the server
//   tr           that row's <tr> element
//   element      the question's own box
//   saving       true while an answer is being sent to the server
//   openedBy     the click that opened it, so that same click is not also
//                read as a click outside it (see setUpDashboardControls)
let callPrompt = null;

let searchTimer = null;
let toastTimer = null;

// ---------------------------------------------------------------------------
// 2. Start up and sign-in
// ---------------------------------------------------------------------------
document.getElementById("tenant-name").textContent = TENANT_NAME;
document.getElementById("retry-button").addEventListener("click", retry);
document.getElementById("sign-out-button").addEventListener("click", signOut);
setUpDashboardControls();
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
    const data = await postToServer({ action: "getDashboard" });
    renderDashboard(data);
    showAccount(data.signed_in_as);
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
 * Fetches fresh numbers without the "Loading..." screen, so the page stays
 * where it is after a quick action. A failure here only shows a toast: the
 * call itself was already saved.
 */
async function refreshInBackground() {
  try {
    renderDashboard(await postToServer({ action: "getDashboard" }));
  } catch (err) {
    showToast("Your call was saved, but the numbers could not refresh: " + err.message, "error");
  }
}

/**
 * Sends one request to the web app and returns the data object when the
 * server says ok. For anything else it throws an Error with a message a
 * clinic user can read. When the server refused the sign-in, the Error also
 * carries the server's code ("auth_required" or "not_allowed") and email.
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
    response = await fetch(DASHBOARD_URL, {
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
    throw new Error("The server reported a problem: " + reason);
  }
  return data;
}

/** Fills in the five tiles, the table and any open detail panel from the server's data. */
function renderDashboard(data) {
  dashboardData = data;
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

  const rows = contactTableRows(data);
  fillPractitionerFilter(rows);
  renderContactTable(rows);
  applyFilters();
  if (openPanel) renderPanel(openPanel);

  document.getElementById("last-updated").textContent =
    "Last updated: " + formatTimestamp(new Date());
}

/**
 * The rows for the "Patients needing contact" table: every late follow-up,
 * most days late first, then every follow-up due in the next 7 days, soonest
 * first. Each row gets two fields the table reads:
 *   days_late  how many days ago the follow-up was due. 0 means due today,
 *              and a negative number means not due yet (-3 is "due in 3 days")
 *   status     "in_trouble", "overdue", "recently_due" or "due_soon" (picks the badge)
 *
 * The server sends three lists, each already sorted:
 *   overdue_patients        more than 7 days late, most late first
 *   recently_due_patients   1 to 7 days late, most late first
 *   due_soon_patients       due today to 7 days ahead, soonest first
 * The lists never overlap in days, so joining them in that order keeps the
 * whole table sorted by days_late, largest first: the most urgent row is
 * always at the top. A list the web app does not send (an older deployment)
 * is treated as empty.
 */
function contactTableRows(data) {
  const overdue = (data.overdue_patients || []).map((row) =>
    Object.assign({}, row, { days_late: row.days_overdue, status: row.tier })
  );
  const recentlyDue = (data.recently_due_patients || []).map((row) =>
    Object.assign({}, row, { status: "recently_due" })
  );
  const dueSoon = (data.due_soon_patients || []).map((row) =>
    // Written as 0 - days_until, not -days_until, so a follow-up due today
    // gets 0 and not JavaScript's "negative zero".
    Object.assign({}, row, { days_late: 0 - row.days_until, status: "due_soon" })
  );
  return overdue.concat(recentlyDue, dueSoon);
}

/**
 * Rebuilds the table body from contactTableRows(), in the order given.
 *
 * This runs again after every saved call, when fresh numbers arrive. If a
 * "Did you reach them?" question is open at that moment, the same question
 * box is moved into the rebuilt row, so whatever the person was doing (even
 * a save that is still running) carries on. Keyboard focus is put back too.
 */
function renderContactTable(rows) {
  const table = document.getElementById("overdue-table");
  const emptyMessage = document.getElementById("no-overdue-message");
  const toolbar = document.getElementById("overdue-toolbar");
  const tbody = document.getElementById("overdue-rows");

  // Note where keyboard focus is, so it can go back there after the rebuild:
  // inside the open question, or on one row's Log call button.
  const focused = document.activeElement;
  const focusInPrompt = Boolean(callPrompt && callPrompt.element.contains(focused));
  const focusedKey =
    !focusInPrompt && tbody.contains(focused) && focused.classList.contains("log-call-button")
      ? focused.dataset.key
      : null;

  tbody.replaceChildren(); // clear rows from any earlier load

  const empty = rows.length === 0;
  table.hidden = empty;
  toolbar.hidden = empty;
  emptyMessage.hidden = !empty;

  const rowsByKey = new Map();
  rows.forEach((row) => {
    const tr = document.createElement("tr");
    // What the search box looks through, and the practitioner filter's value.
    tr.dataset.search = searchText([row.full_name, row.primary_phone, row.assigned_practitioner]);
    tr.dataset.practitioner = practitionerKey(row.assigned_practitioner);
    tr.dataset.key = rowKey(row);

    tr.appendChild(makeCell("Name", row.full_name));
    tr.appendChild(makeCell("Phone", makePhoneLink(row.primary_phone)));
    tr.appendChild(makeCell("Follow-up type", formatFollowupType(row.followup_type)));
    tr.appendChild(makeCell("Scheduled date", formatDate(row.scheduled_date)));
    tr.appendChild(makeCell("When", describeWhen(row.days_late)));
    tr.appendChild(makeCell("Status", makeStatusBadge(row.status)));
    tr.appendChild(makeCell("Assigned practitioner", row.assigned_practitioner || "Not assigned"));
    tr.appendChild(makeCell("Log a call", makeLogCallButton(row, tr), "actions"));
    tbody.appendChild(tr);
    rowsByKey.set(tr.dataset.key, tr);
  });

  if (callPrompt) {
    const newTr = rowsByKey.get(callPrompt.key);
    if (newTr) {
      newTr.querySelector(".actions").replaceChildren(callPrompt.element);
      callPrompt.tr = newTr;
      if (focusInPrompt) focused.focus(); // moving an element drops its focus
    } else if (!callPrompt.saving) {
      // The follow-up is no longer on the list (someone else logged it), so
      // the question has nothing to answer.
      callPrompt = null;
      if (focusInPrompt) document.getElementById("search-input").focus();
    }
  }

  if (focusedKey && rowsByKey.has(focusedKey)) {
    rowsByKey.get(focusedKey).querySelector(".log-call-button").focus();
  }
}

/**
 * The text that identifies one table row, for example
 * "P-0007|week_6|2026-12-20". The same patient can have several follow-ups,
 * so the type and date are part of it.
 */
function rowKey(row) {
  return [row.patient_id, row.followup_type, row.scheduled_date].join("|");
}

// ---------------------------------------------------------------------------
// 4. Search and practitioner filter
// ---------------------------------------------------------------------------
/** Wires up the search box, the filter, the tiles and the panel's Close button. */
function setUpDashboardControls() {
  const search = document.getElementById("search-input");
  search.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(applyFilters, SEARCH_DELAY_MS);
  });
  document.getElementById("practitioner-filter").addEventListener("change", applyFilters);

  // Tiles are real buttons, so Enter and Space already press them.
  document.querySelectorAll(".tile-button").forEach((tile) => {
    tile.addEventListener("click", () => togglePanel(tile.dataset.panel));
  });
  document.getElementById("detail-close-button").addEventListener("click", () => {
    const tile = document.querySelector('.tile-button[data-panel="' + openPanel + '"]');
    togglePanel(null);
    if (tile) tile.focus(); // put keyboard users back where they were
  });

  // The "Did you reach them?" question closes when the person clicks or taps
  // anywhere outside it, or presses Escape. The click that opened it reaches
  // this listener too, after the Log call button has handled it, so that one
  // click is skipped.
  document.addEventListener("click", (event) => {
    if (!callPrompt || event === callPrompt.openedBy) return;
    if (callPrompt.element.contains(event.target)) return;
    cancelCallPrompt(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !callPrompt) return;
    // Only send focus back to the row's Log call button if it was in the
    // question (or nowhere). If the person had moved on, leave it there.
    const focused = document.activeElement;
    const focusWasInPrompt = callPrompt.element.contains(focused) || focused === document.body;
    cancelCallPrompt(focusWasInPrompt);
  });
}

/**
 * Hides the table rows that don't match the search box and the practitioner
 * filter. Both apply together. Search ignores capitals, and spaces inside
 * phone numbers ("082 000" finds 0820001234).
 */
function applyFilters() {
  const query = searchText([document.getElementById("search-input").value]);
  const practitioner = document.getElementById("practitioner-filter").value;
  const rows = Array.from(document.getElementById("overdue-rows").children);

  let shown = 0;
  rows.forEach((tr) => {
    const matchesSearch = query === "" || tr.dataset.search.includes(query);
    const matchesPractitioner = practitioner === "" || tr.dataset.practitioner === practitioner;
    tr.hidden = !(matchesSearch && matchesPractitioner);
    if (!tr.hidden) shown++;
  });

  const filtering = query !== "" || practitioner !== "";
  document.getElementById("no-match-message").hidden = !(rows.length > 0 && shown === 0);
  document.getElementById("filter-count").textContent =
    filtering && rows.length > 0 ? "Showing " + shown + " of " + rows.length : "";
}

/**
 * Fills the practitioner dropdown with the names in the current rows,
 * keeping the person's choice if that name is still there.
 */
function fillPractitionerFilter(rows) {
  const select = document.getElementById("practitioner-filter");
  const previous = select.value;

  const names = new Map(); // key -> label
  rows.forEach((row) => {
    names.set(
      practitionerKey(row.assigned_practitioner),
      row.assigned_practitioner || "Not assigned"
    );
  });
  const sorted = Array.from(names.entries()).sort((a, b) => a[1].localeCompare(b[1]));

  const options = [new Option("All practitioners", "")];
  sorted.forEach(([key, label]) => options.push(new Option(label, key)));
  select.replaceChildren(...options);
  select.value = names.has(previous) ? previous : "";
}

/** The filter's value for a practitioner. Blank names share one "Not assigned" key. */
function practitionerKey(name) {
  return name ? "name:" + name.trim().toLowerCase() : "none";
}

/** Joins values into one lower-case string without spaces, for searching. */
function searchText(values) {
  return values.filter(Boolean).join("|").toLowerCase().replace(/\s+/g, "");
}

// ---------------------------------------------------------------------------
// 5. Detail panel under the tiles
// ---------------------------------------------------------------------------
/**
 * Opens the panel for a tile, swaps it to another tile, or closes it when
 * the open tile is pressed again (or when `name` is null).
 */
function togglePanel(name) {
  openPanel = name && name !== openPanel ? name : null;
  document.querySelectorAll(".tile-button").forEach((tile) => {
    const isOpen = tile.dataset.panel === openPanel;
    tile.setAttribute("aria-expanded", String(isOpen));
    tile.classList.toggle("is-selected", isOpen);
  });
  const panel = document.getElementById("detail-panel");
  if (!openPanel) {
    panel.hidden = true;
    return;
  }
  renderPanel(openPanel);
  panel.hidden = false;
  // Restart the slide-in animation each time the content changes.
  panel.classList.remove("is-entering");
  void panel.offsetWidth; // makes the browser notice the class was removed
  panel.classList.add("is-entering");
}

/** Fills the panel with the list (or explanation) for one tile. */
function renderPanel(name) {
  const data = dashboardData || {};
  const list = document.getElementById("detail-list");
  list.replaceChildren();

  if (name === "success-rate") {
    setText("detail-title", "30-day contact success rate");
    setText("detail-intro", successRateExplanation(data));
    return;
  }

  const panels = {
    "due-soon": {
      title: "Due in the next 7 days",
      rows: data.due_soon_patients,
      total: data.due_soon,
      when: (row) => describeWhen(0 - row.days_until),
      empty: "Nobody is due in the next 7 days.",
    },
    "recently-due": {
      title: "Recently due (1 to 7 days late)",
      rows: data.recently_due_patients,
      total: data.recently_due,
      when: (row) => describeWhen(row.days_late),
      empty: "Nobody is 1 to 7 days late.",
    },
    overdue: {
      title: "More than 7 days late",
      rows: data.overdue_patients,
      total: data.overdue_count,
      when: (row) =>
        describeWhen(row.days_overdue) + (row.tier === "in_trouble" ? ", in trouble" : ""),
      empty: "No overdue patients. Well done.",
    },
  };
  const panel = panels[name];
  setText("detail-title", panel.title);

  if (!Array.isArray(panel.rows)) {
    // The web app is still on the version before this page was updated.
    setText("detail-intro", "This list appears once the updated web app is deployed.");
    return;
  }
  if (panel.rows.length === 0) {
    setText("detail-intro", panel.empty);
    return;
  }
  const shownNote =
    panel.total > panel.rows.length ? " The " + panel.rows.length + " most urgent are listed." : "";
  setText("detail-intro", plural(panel.total, "follow-up") + "." + shownNote);
  panel.rows.forEach((row) => list.appendChild(makePanelItem(row, panel.when(row))));
}

/** One person in the detail panel: name and when, then phone, type and practitioner. */
function makePanelItem(row, when) {
  const item = document.createElement("li");
  item.className = "detail-item";

  const top = document.createElement("div");
  top.className = "detail-item-top";
  const name = document.createElement("span");
  name.className = "detail-name";
  name.textContent = row.full_name;
  const whenText = document.createElement("span");
  whenText.className = "detail-when";
  whenText.textContent = when;
  top.append(name, whenText);

  const meta = document.createElement("div");
  meta.className = "detail-meta";
  meta.append(
    makePhoneLink(row.primary_phone),
    document.createTextNode(
      " · " +
        formatFollowupType(row.followup_type) +
        ", " +
        formatDate(row.scheduled_date) +
        " · " +
        (row.assigned_practitioner || "Not assigned")
    )
  );
  item.append(top, meta);
  return item;
}

/** The success rate panel's text, using the call counts the server sends. */
function successRateExplanation(data) {
  const attempts = data.contact_attempts_30d;
  const reached = data.contact_successes_30d;
  const meaning =
    "Out of every call logged in the last 30 days, this is the share where the team reached " +
    "the patient or their family (marked Yes). Calls marked No or Partial count as not reached.";
  if (typeof attempts !== "number") return meaning;
  if (attempts === 0)
    return meaning + " No calls were logged in the last 30 days, so there is no rate yet.";
  return meaning + " " + plural(attempts, "call") + " logged, " + reached + " reached.";
}

// ---------------------------------------------------------------------------
// 6. Logging a call from a table row
// ---------------------------------------------------------------------------
// Each row ends with one neutral "Log call" button. Pressing it swaps the
// button for a small question inside the row:
//
//   Did you reach them?   [Reached] [Partly] [No answer] [Cancel]
//
// Reached saves contact_successful "yes", which closes that follow-up, so the
// row fades out. Partly ("partial") and No answer ("no") leave the follow-up
// open: the question closes and the row keeps a fresh Log call button for
// the next try. Cancel, Escape or a click outside closes it and saves nothing.

/** The "Log call" button at the end of a row. */
function makeLogCallButton(row, tr) {
  const button = makeActionButton("Log call", "log-call-button");
  button.setAttribute("aria-label", "Log call for " + row.full_name);
  // Lets renderContactTable() find this row's button again to put focus back.
  button.dataset.key = tr.dataset.key;
  button.addEventListener("click", (event) => openCallPrompt(row, tr, event));
  return button;
}

/**
 * Swaps a row's Log call button for the "Did you reach them?" question, and
 * closes any question open in another row. Focus goes to Reached, so a
 * keyboard user can press Enter on Log call and then Enter again to save
 * "Reached".
 *
 * While an answer is being saved, a click on another row's Log call button
 * does nothing, so one save always finishes before the next question opens.
 */
function openCallPrompt(row, tr, openedBy) {
  if (callPrompt && callPrompt.saving) return;
  closeCallPrompt(false);

  // role="group" with a name: when focus moves inside, a screen reader reads
  // out "Log call for <name>" before the first button.
  const prompt = document.createElement("div");
  prompt.className = "call-prompt";
  prompt.setAttribute("role", "group");
  prompt.setAttribute("aria-label", "Log call for " + row.full_name);

  const question = document.createElement("p");
  question.className = "call-question";
  question.textContent = "Did you reach them?";

  const buttons = document.createElement("div");
  buttons.className = "call-answers";
  CALL_ANSWERS.forEach((answer) => {
    const button = makeActionButton(answer.label, "call-answer");
    button.setAttribute("aria-label", answer.label + ", " + row.full_name);
    button.addEventListener("click", () => saveCall(answer, button));
    buttons.appendChild(button);
  });
  const cancel = makeActionButton("Cancel", "call-cancel");
  cancel.setAttribute("aria-label", "Cancel, " + row.full_name);
  cancel.addEventListener("click", () => cancelCallPrompt(true));
  buttons.appendChild(cancel);

  prompt.append(question, buttons);
  prompt.addEventListener("keydown", (event) => {
    // Holding Enter down repeats it. The first press opened this question;
    // the repeats must not then save "Reached" by themselves.
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  });

  tr.querySelector(".actions").replaceChildren(prompt);
  callPrompt = { key: tr.dataset.key, row, tr, element: prompt, saving: false, openedBy };
  buttons.querySelector(".call-answer").focus();
}

/**
 * Closes the open question without saving anything (Cancel, Escape or a
 * click outside it). Does nothing while an answer is being saved, so the
 * person always sees how the save ended.
 */
function cancelCallPrompt(returnFocus) {
  if (callPrompt && callPrompt.saving) return;
  closeCallPrompt(returnFocus);
}

/**
 * Puts a fresh Log call button back where the open question was. With
 * returnFocus, keyboard focus goes to that button, so the person is back
 * where they started.
 */
function closeCallPrompt(returnFocus) {
  if (!callPrompt) return;
  const { row, tr, element } = callPrompt;
  callPrompt = null;
  const button = makeLogCallButton(row, tr);
  element.replaceWith(button);
  if (returnFocus) button.focus();
}

/**
 * Saves the answer the person pressed as a phone call, through the
 * addFollowup action.
 *
 * While it is sending, all four buttons are disabled and the pressed one
 * shows a spinner. If the save fails, nothing was written: an error toast
 * says why, the buttons work again and the question stays open, so the
 * person can simply press the answer again.
 */
async function saveCall(answer, pressedButton) {
  const state = callPrompt;
  if (!state || state.saving) return;
  state.saving = true;
  const buttons = Array.from(state.element.querySelectorAll(".action-button"));
  setBusy(buttons, pressedButton, true);

  try {
    await postToServer({ action: "addFollowup", followup: followupForCall(state.row, answer) });
  } catch (err) {
    state.saving = false;
    setBusy(buttons, pressedButton, false);
    showToast("Not saved: " + err.message, "error");
    pressedButton.focus();
    return;
  }

  state.saving = false;
  showToast(answer.saved(state.row.full_name), "success");
  if (answer.result === "yes") {
    // The follow-up is closed, so its row leaves the list. The buttons stay
    // disabled while it fades out.
    pressedButton.classList.remove("is-busy");
    pressedButton.removeAttribute("aria-busy");
    callPrompt = null;
    removeRow(state.tr);
  } else {
    closeCallPrompt(true);
  }
  refreshInBackground();
}

/**
 * The follow-up row a call saves. It carries the table row's own patient,
 * type and scheduled date, so the server knows which planned contact the
 * call was about. The call is dated today in South Africa.
 */
function followupForCall(row, answer) {
  return {
    patient_id: row.patient_id,
    scheduled_date: row.scheduled_date,
    followup_type: row.followup_type,
    contact_successful: answer.result,
    contact_method: "phone",
    contact_attempted_date: todayInSouthAfrica(),
  };
}

/** Disables the question's buttons and shows the spinner on the pressed one, or undoes that. */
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

/**
 * Fades a row out, then removes it. Keyboard focus moves to the Log call
 * button of the next row the search and filter still show, or to the
 * search box when there is none.
 */
function removeRow(tr) {
  tr.classList.add("row-leaving");
  setTimeout(() => {
    // If fresh numbers already rebuilt the table, this row is gone and focus
    // has been looked after there.
    if (!tr.isConnected) return;
    let next = tr.nextElementSibling;
    while (next && next.hidden) next = next.nextElementSibling;
    tr.remove();
    applyFilters();
    const target = next && next.querySelector(".log-call-button");
    (target || document.getElementById("search-input")).focus();
  }, ROW_FADE_MS);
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

// ---------------------------------------------------------------------------
// 7. Toast messages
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
// 8. Small builders for the table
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

/** A coloured label for a table row's status, for example "Recently due" in amber. */
function makeStatusBadge(status) {
  const badge = document.createElement("span");
  const style = STATUS_BADGES[status] || STATUS_BADGES.overdue;
  badge.className = "badge " + style.className;
  badge.textContent = style.label;
  return badge;
}

// ---------------------------------------------------------------------------
// 9. Formatting helpers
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

/**
 * When a follow-up is due, in words, for the table's "When" column and the
 * detail panel. daysLate is how many days ago it was due, so a negative
 * number means it is not due yet:
 *   12 -> "12 days late", 1 -> "1 day late", 0 -> "Due today", -3 -> "Due in 3 days"
 */
function describeWhen(daysLate) {
  if (daysLate > 0) return plural(daysLate, "day") + " late";
  if (daysLate === 0) return "Due today";
  return "Due in " + plural(0 - daysLate, "day");
}

/** "1 day", "3 days". */
function plural(count, word) {
  return count + " " + word + (count === 1 ? "" : "s");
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

/** Puts a value on the page as plain text. */
function setText(elementId, value) {
  document.getElementById(elementId).textContent = String(value);
}

/** Shows the sign-in panel, with an optional message above the button. */
function showSignedOut(message) {
  idToken = null;
  showAccount(null);
  // Remove patient details left over from a signed-in view, so nothing
  // personal stays in the page on a shared computer.
  dashboardData = null;
  callPrompt = null;
  document.getElementById("overdue-rows").replaceChildren();
  document.getElementById("detail-list").replaceChildren();
  togglePanel(null);
  document.getElementById("search-input").value = "";
  fillPractitionerFilter([]);
  hideToast();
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
