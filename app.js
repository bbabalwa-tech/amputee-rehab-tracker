/**
 * Amputee Rehab Tracker: dashboard page
 *
 * Runs in the browser. The person first signs in with Google. The page then
 * sends their Google sign-in token to the Apps Script web app (doPost in
 * backend/Code.gs), which checks the token and the Staff tab and answers with
 * the dashboard numbers and lists. The page fills in the five tiles and the
 * "Patients needing contact" table. The table lists every follow-up that is
 * late, then every follow-up due in the next 7 days:
 *   more than 7 days late   badge "Overdue" (Warm Coral) or "Critical" (Critical Red,
 *                           more than 21 days late, with a small "i" that explains why)
 *   1 to 7 days late        badge "Recently due" (Sunshine)
 *   due today to 7 days on  badge "Due soon" (Deep Atlantic outline)
 * The due soon rows are there so a call can be logged on or before its date,
 * which is what lets a clinic aim for no late calls at all.
 *
 * What the person can do on the page:
 *   - press a tile to see the patients behind that number (the detail panel).
 *     The "Total active patients" tile lists every active patient, A to Z,
 *     with a search box, so anyone can be found from here, not only the
 *     patients who are due or late
 *   - press a patient's name (in the table or the panel) to open their record
 *   - search the table by name, phone or practitioner, and filter it by
 *     practitioner
 *   - log a call from a table row: the row's "Log call" button opens a small
 *     "Did you reach them?" question inside the row, with Reached, Partly,
 *     No answer and Cancel. An answer saves a follow-up row through the
 *     addFollowup action. It works the same on a row that is not due yet:
 *     "Reached" closes that follow-up, so it never turns late.
 *
 * What is in this file:
 *   Settings              the dashboard's own numbers (the clinic settings are in shared.js)
 *   loadDashboard()       shows "loading", fetches the data, then shows it or an error
 *   renderDashboard()     puts the numbers and rows on the page
 *   search and filter     applyFilters() hides table rows that don't match
 *   detail panel          togglePanel() opens and closes the list under the tiles;
 *                         renderAllActivePanel() and applyPanelSearch() run the
 *                         searchable all-patients list
 *   logging a call        openCallPrompt() asks the question, saveCall() saves the answer
 *   format and helper functions
 *
 * shared.js is loaded before this file. It holds what this page shares with
 * the patient record page: signing in, postToServer(), the loading and error
 * panels, toasts and the date helpers. Each patient's name links to their
 * record page (patient.html).
 *
 * Safety notes:
 *  - Every value from the server is put on the page with textContent, never
 *    innerHTML. A name typed as "<script>..." is shown as plain text and
 *    never runs as code.
 *  - Signing in, and how long the sign-in is kept, is explained at the top
 *    of shared.js.
 */
"use strict";

// ---------------------------------------------------------------------------
// 1. Settings for this page
// ---------------------------------------------------------------------------
// Success rate colours, in percent: 80 and up is Eucalyptus (success), 60 to
// 79 Sunshine (amber), below 60 Critical Red (red).
const SUCCESS_RATE_GOOD_FROM = 80;
const SUCCESS_RATE_FAIR_FROM = 60;

// Wait this long after the last key press before filtering the table, so the
// rows don't flicker while someone is still typing.
const SEARCH_DELAY_MS = 150;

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

// CRITICAL_AFTER_DAYS and CRITICAL_EXPLANATION (what the small "i" beside the
// critical count and the Critical badge says) are in shared.js, because the
// patient page's Critical badge uses them too.

// The label and colour for each status in the table. The class names match
// the .badge-... rules in style.css.
const STATUS_BADGES = {
  critical: { label: "Critical", className: "badge-critical" }, // Critical Red, more than 21 days late
  overdue: { label: "Overdue", className: "badge-overdue" }, // Warm Coral, 8 to 21 days late
  recently_due: { label: "Recently due", className: "badge-recently-due" }, // Sunshine, 1 to 7 days late
  due_soon: { label: "Due soon", className: "badge-due-soon" }, // Deep Atlantic outline, due today to 7 days ahead
};

// The last dashboard answer from the server, used by the detail panel and the
// practitioner filter. null when nothing is loaded.
let dashboardData = null;

// Which tile's detail panel is open ("all-active", "due-soon", "recently-due",
// "overdue", "success-rate"), or null when it is closed.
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
let panelSearchTimer = null;

// ---------------------------------------------------------------------------
// 2. Start up
// ---------------------------------------------------------------------------
setUpDashboardControls();
startPage({ viewId: "dashboard", load: loadDashboard, clear: clearDashboard });

// ---------------------------------------------------------------------------
// 3. Load and show the data
// ---------------------------------------------------------------------------
async function loadDashboard() {
  showLoading("Loading the latest numbers...");
  try {
    const data = await postToServer({ action: "getDashboard" });
    renderDashboard(data);
    showAccount(data.signed_in_as);
    showState("ready");
  } catch (err) {
    showLoadError(err);
  }
}

/** Removes every patient detail from the page (startPage calls this on sign out). */
function clearDashboard() {
  dashboardData = null;
  callPrompt = null;
  document.getElementById("overdue-rows").replaceChildren();
  document.getElementById("detail-list").replaceChildren();
  togglePanel(null);
  document.getElementById("search-input").value = "";
  document.getElementById("detail-search-input").value = "";
  fillPractitionerFilter([]);
  document.getElementById("last-updated").textContent = "Not loaded yet";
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

/** Fills in the five tiles, the table and any open detail panel from the server's data. */
function renderDashboard(data) {
  dashboardData = data;
  setText("active-count", data.total_active_patients);
  setText("due-soon-count", data.due_soon);
  setText("recently-due-count", countOrNoData(data.recently_due));
  setText("overdue-count", data.overdue_count);
  // An older web app (before Session 10) sends no critical_count; the note
  // then stays empty instead of saying "undefined critical".
  setText(
    "critical-note",
    typeof data.critical_count === "number" ? data.critical_count + " critical" : ""
  );

  const rate = data.contact_success_rate_30d;
  setText("success-rate", rate === null ? "No data" : rate + "%");
  const rateTile = document.getElementById("success-rate-tile");
  rateTile.classList.remove("tone-neutral", "tone-success", "tone-amber", "tone-red");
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
 *   status     "critical", "overdue", "recently_due" or "due_soon" (picks the badge)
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

    tr.appendChild(makeCell("Name", makePatientLink(row)));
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
  document.getElementById("detail-search-input").addEventListener("input", () => {
    clearTimeout(panelSearchTimer);
    panelSearchTimer = setTimeout(applyPanelSearch, SEARCH_DELAY_MS);
  });

  // The "i" on the overdue tile. It sits beside the tile button, not inside
  // it, because a button inside a button is not allowed in HTML.
  document
    .getElementById("critical-tile-tip")
    .appendChild(makeInfoTip("What critical means", CRITICAL_EXPLANATION));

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
    // A tap anywhere else closes an info tip opened by a tap.
    hideInfoTipsOutside(event.target);
    if (!callPrompt || event === callPrompt.openedBy) return;
    if (callPrompt.element.contains(event.target)) return;
    cancelCallPrompt(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    // Escape closes an open info tip first, and only that.
    if (hideShownInfoTips()) return;
    if (!callPrompt) return;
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
  const previous = openPanel;
  openPanel = name && name !== openPanel ? name : null;
  // A panel that has just opened starts with an empty search box. (When
  // fresh numbers arrive, renderPanel runs again without coming through
  // here, so a search the person is in the middle of is kept.)
  if (openPanel !== previous) document.getElementById("detail-search-input").value = "";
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
  // The search box and the scrolling list belong to the all-patients panel
  // only; renderAllActivePanel turns them back on.
  document.getElementById("detail-search").hidden = true;
  document.getElementById("detail-no-match").hidden = true;
  list.classList.remove("detail-list-scroll");

  if (name === "all-active") {
    renderAllActivePanel(data.all_active_patients);
    return;
  }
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
      when: (row) => describeWhen(row.days_overdue) + (row.tier === "critical" ? ", critical" : ""),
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
  const shown = panel.rows.length;
  const shownNote =
    panel.total > shown
      ? shown === 1
        ? " The most urgent is listed."
        : " The " + shown + " most urgent are listed."
      : "";
  setText("detail-intro", plural(panel.total, "follow-up") + "." + shownNote);
  panel.rows.forEach((row) => list.appendChild(makePanelItem(row, panel.when(row))));
}

/** One person in the detail panel: name and when, then phone, type and practitioner. */
function makePanelItem(row, when) {
  const item = document.createElement("li");
  item.className = "detail-item";

  const top = document.createElement("div");
  top.className = "detail-item-top";
  const name = makePatientLink(row);
  name.classList.add("detail-name");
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

/**
 * The "Total active patients" panel: every active patient, A to Z (the
 * server sorts them), with a search box on top. Each row is the patient's
 * name (a link to their record), their phone (tap to call) and their
 * practitioner. The list scrolls inside the panel, so a clinic with hundreds
 * of patients doesn't push the contact table far down the page.
 */
function renderAllActivePanel(rows) {
  const list = document.getElementById("detail-list");
  setText("detail-title", "All active patients");

  if (!Array.isArray(rows)) {
    // The web app is still on the version before this page was updated.
    setText("detail-intro", "This list appears once the updated web app is deployed.");
    return;
  }
  if (rows.length === 0) {
    setText("detail-intro", "No active patients yet.");
    return;
  }
  setText(
    "detail-intro",
    plural(rows.length, "active patient") + ", A to Z. Press a name to open their record."
  );
  document.getElementById("detail-search").hidden = false;
  list.classList.add("detail-list-scroll");
  rows.forEach((row) => list.appendChild(makeAllActiveItem(row)));
  applyPanelSearch();
}

/** One row of the all-patients list: name on top, then phone and practitioner. */
function makeAllActiveItem(row) {
  const item = document.createElement("li");
  item.className = "detail-item";
  // What the panel's search box looks through: the same three things, and
  // the same matching rules, as the search box over the contact table.
  item.dataset.search = searchText([row.full_name, row.primary_phone, row.assigned_practitioner]);

  const top = document.createElement("div");
  top.className = "detail-item-top";
  const name = makePatientLink(row);
  name.classList.add("detail-name");
  top.append(name);

  const meta = document.createElement("div");
  meta.className = "detail-meta";
  meta.append(
    makePhoneLink(row.primary_phone),
    document.createTextNode(" · " + (row.assigned_practitioner || "Not assigned"))
  );
  item.append(top, meta);
  return item;
}

/**
 * Hides the all-patients rows that don't match the panel's search box. Like
 * the table search, it ignores capitals and spaces, so "082 000" finds
 * 0820001234 and "van wyk" finds "Johannes van Wyk".
 */
function applyPanelSearch() {
  if (openPanel !== "all-active") return;
  const query = searchText([document.getElementById("detail-search-input").value]);
  const rows = Array.from(document.getElementById("detail-list").children);

  let shown = 0;
  rows.forEach((item) => {
    item.hidden = query !== "" && !item.dataset.search.includes(query);
    if (!item.hidden) shown++;
  });

  document.getElementById("detail-no-match").hidden = !(rows.length > 0 && shown === 0);
  document.getElementById("detail-search-count").textContent =
    query !== "" && rows.length > 0 ? "Showing " + shown + " of " + rows.length : "";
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

// ---------------------------------------------------------------------------
// 7. Small builders for the table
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

/**
 * The patient's name as a link to their record page (patient.html). A row
 * with no patient_id (which should not happen) shows the name as plain text.
 *
 * While a call is being saved, the link waits: leaving the page then could
 * stop the save halfway, and the person would not see whether it worked.
 */
function makePatientLink(row) {
  if (!row.patient_id) {
    const text = document.createElement("span");
    text.textContent = row.full_name;
    return text;
  }
  const link = document.createElement("a");
  link.className = "patient-link";
  link.href = patientPageUrl(row.patient_id);
  link.textContent = row.full_name;
  link.addEventListener("click", (event) => {
    if (callPrompt && callPrompt.saving) {
      event.preventDefault();
      showToast("Please wait: a call is still saving.", "error");
    }
  });
  return link;
}

/**
 * A coloured label for a table row's status, for example "Recently due" in
 * Sunshine. A Critical badge comes with an info tip saying what critical means.
 */
function makeStatusBadge(status) {
  const badge = document.createElement("span");
  const style = STATUS_BADGES[status] || STATUS_BADGES.overdue;
  badge.className = "badge " + style.className;
  badge.textContent = style.label;
  return status === "critical" ? makeCriticalBadge(badge) : badge;
}

// ---------------------------------------------------------------------------
// 8. Formatting helpers
// ---------------------------------------------------------------------------
/**
 * A count from the server, or "No data" when the server sent none. The
 * Recently due count only exists once the updated backend/Code.gs is
 * deployed, so until then its tile says "No data" instead of "undefined".
 */
function countOrNoData(count) {
  return typeof count === "number" ? count : "No data";
}

/**
 * "success", "amber" or "red" for the success rate tile, the end of its
 * tone-... class in style.css. No data yet is "neutral" (Deep Atlantic): no
 * colour that reads as good or bad.
 */
function successRateTone(rate) {
  if (rate === null) return "neutral";
  if (rate >= SUCCESS_RATE_GOOD_FROM) return "success";
  if (rate >= SUCCESS_RATE_FAIR_FROM) return "amber";
  return "red";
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
