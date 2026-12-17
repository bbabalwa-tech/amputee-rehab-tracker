/**
 * Amputee Rehab Tracker: dashboard page
 *
 * Runs in the browser. On page load it asks the Apps Script web app for the
 * dashboard numbers (doGet in backend/Code.gs), then fills in the four tiles
 * and the "Patients needing contact" table.
 *
 * What is in this file:
 *   Settings              which clinic's web app to read, and the clinic name
 *   loadDashboard()       shows "loading", fetches the data, then shows it or an error
 *   fetchDashboardData()  the network call, with clear error messages
 *   renderDashboard()     puts the numbers and rows on the page
 *   format and helper functions
 *
 * Safety note: every value from the server is put on the page with
 * textContent, never innerHTML. A name typed as "<script>..." is shown as
 * plain text and never runs as code.
 */
"use strict";

// ---------------------------------------------------------------------------
// 1. Settings for this clinic
// ---------------------------------------------------------------------------
// To point this page at another clinic, change these two lines.
const DASHBOARD_URL =
  "https://script.google.com/macros/s/AKfycbykOMc83_OLwWxSQ08WNI5Sa8nCEmotZocJBBR0xF52AyLRUGMXaAb2xNynhrsY3zez5w/exec";
const TENANT_NAME = "Demo Clinic";

// Success rate colours, in percent: 80 and up is neutral, 60 to 79 amber,
// below 60 red.
const SUCCESS_RATE_GOOD_FROM = 80;
const SUCCESS_RATE_FAIR_FROM = 60;

// Stop waiting for the web app after 30 seconds. Apps Script can take a few
// seconds to wake up, so this is deliberately generous.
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

// ---------------------------------------------------------------------------
// 2. Start up
// ---------------------------------------------------------------------------
document.getElementById("tenant-name").textContent = TENANT_NAME;
document.getElementById("retry-button").addEventListener("click", loadDashboard);
loadDashboard();

// ---------------------------------------------------------------------------
// 3. Load and show the data
// ---------------------------------------------------------------------------
async function loadDashboard() {
  showState("loading");
  try {
    const data = await fetchDashboardData();
    renderDashboard(data);
    document.getElementById("last-updated").textContent =
      "Last updated: " + formatTimestamp(new Date());
    showState("dashboard");
  } catch (err) {
    document.getElementById("error-message").textContent = err.message;
    showState("error");
    document.getElementById("retry-button").focus();
  }
}

/**
 * Gets the dashboard JSON from the web app. Returns the data object when the
 * server says ok, and throws an Error with a message a clinic user can read
 * for anything else.
 *
 * The request is a plain GET with no extra headers, so the browser treats it
 * as a "simple request" and doesn't first send a permission check (a CORS
 * preflight) that Apps Script can't answer. The abort signal only lets us
 * stop waiting; it adds no headers.
 */
async function fetchDashboardData() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(DASHBOARD_URL, { signal: controller.signal });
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
  } catch (err) {
    // Usually means Google sent a web page (for example a sign-in page)
    // instead of JSON, which happens if the web app's access setting changed.
    throw new Error(
      "The server's answer was not in the expected format. Check that the web app is " +
        "still deployed with access set to Anyone."
    );
  }

  if (!data || data.ok !== true) {
    const reason = data && data.error ? data.error : "no reason given";
    throw new Error("The server reported a problem: " + reason);
  }
  return data;
}

/** Fills in the four tiles and the overdue table from the server's data. */
function renderDashboard(data) {
  setText("active-count", data.total_active_patients);
  setText("due-soon-count", data.due_soon);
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

/** Shows one of "loading", "error" or "dashboard" and hides the other two. */
function showState(state) {
  document.getElementById("loading-state").hidden = state !== "loading";
  document.getElementById("error-state").hidden = state !== "error";
  document.getElementById("dashboard").hidden = state !== "dashboard";
}
