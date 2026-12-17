/**
 * Amputee Rehab Tracker Backend
 *
 * This is the server side of the tracker. It runs on Google's servers as a
 * standalone Apps Script project (not attached to the Sheet), opens the
 * client's Google Sheet by its ID, and writes new patients into it.
 *
 * What is in this file:
 *   CONFIG                  settings for one client (which Sheet, which tabs)
 *   addPatient()            checks and saves one new patient, then writes an audit entry
 *   getDashboardData()      reads both tabs and works out the dashboard numbers
 *   doPost()                web entry point for writing: an HTTP POST becomes addPatient()
 *   doGet()                 web entry point for reading: an HTTP GET returns getDashboardData()
 *   testAddPatient()        editor button: adds one fake patient
 *   testGetDashboardData()  editor button: prints the dashboard numbers
 *
 * Functions whose names end in an underscore (like toCellValue_) are private
 * helpers. Apps Script hides them from the editor's Run menu and they cannot
 * be called from the web, which keeps the list of runnable functions short.
 */

// ---------------------------------------------------------------------------
// 1. Settings for this client
// ---------------------------------------------------------------------------
// V1 uses one spreadsheet per client (spec section 5). To set up a new client,
// copy this project and change these values.
const CONFIG = {
  SHEET_ID: "1z42VxojZPFofy5HY6wqLG_nEZ0CCPzHdRAD-ImCk_U8",
  PATIENTS_TAB: "Patients",
  FOLLOWUPS_TAB: "Followups",
  AUDIT_TAB: "Audit Log",
  TENANT_NAME: "Demo Clinic",
};

// Dashboard rules, in days. Changing a number here changes the dashboard.
const DASHBOARD = {
  DUE_SOON_DAYS: 7, // due soon: scheduled from today up to 7 days ahead
  OVERDUE_AFTER_DAYS: 7, // overdue: scheduled MORE than 7 days ago (spec section 4)
  IN_TROUBLE_AFTER_DAYS: 21, // in trouble: scheduled MORE than 21 days ago
  SUCCESS_RATE_WINDOW_DAYS: 30, // success rate looks back 30 days, today included
  MAX_OVERDUE_ROWS: 50, // most rows the overdue table returns
};

// Fields the client must send. Everything else is optional for now.
const REQUIRED_FIELDS = ["full_name", "primary_phone"];

// Fields the server always fills itself. If the caller sends values for these,
// they are thrown away, so nobody can fake an id, a date or an author.
const SERVER_FILLED_FIELDS = ["patient_id", "created_at", "updated_at", "created_by"];

// ---------------------------------------------------------------------------
// 2. Add a patient
// ---------------------------------------------------------------------------
/**
 * Saves one new patient to the Patients tab and records it in the Audit Log.
 *
 * @param {Object} patientData  Keys are Patients tab column names, for example
 *                              { full_name: "...", primary_phone: "..." }.
 * @return {Object} { ok: true, patient_id: "..." } or { ok: false, error: "..." }
 */
function addPatient(patientData) {
  try {
    // Step 1: make sure we were given an object, not nothing or a list.
    if (!patientData || typeof patientData !== "object" || Array.isArray(patientData)) {
      return { ok: false, error: "patientData must be an object with patient fields." };
    }

    // Step 2: check the required fields are there and not just spaces.
    const missing = REQUIRED_FIELDS.filter(function (field) {
      return isBlank_(patientData[field]);
    });
    if (missing.length > 0) {
      return { ok: false, error: "Missing required field(s): " + missing.join(", ") + "." };
    }

    // Step 3: copy the caller's fields, then set the server-filled ones.
    const now = new Date().toISOString(); // e.g. 2026-12-17T14:05:09.123Z (UTC time)
    const userEmail = Session.getEffectiveUser().getEmail();
    const patientId = Utilities.getUuid();

    const record = {};
    Object.keys(patientData).forEach(function (key) {
      if (SERVER_FILLED_FIELDS.indexOf(key) === -1) {
        record[key] = patientData[key];
      }
    });
    record.patient_id = patientId;
    record.created_at = now;
    record.updated_at = now;
    record.created_by = userEmail;

    // Step 4: open the client's spreadsheet and both tabs.
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const patientsSheet = getTab_(spreadsheet, CONFIG.PATIENTS_TAB);
    const auditSheet = getTab_(spreadsheet, CONFIG.AUDIT_TAB);

    // Step 5: write the patient row, then the audit row.
    appendByHeaders_(patientsSheet, record);
    appendByHeaders_(auditSheet, {
      timestamp: now,
      user_email: userEmail,
      action: "create",
      patient_id: patientId,
      tab_affected: CONFIG.PATIENTS_TAB,
      details: "addPatient (" + CONFIG.TENANT_NAME + ")",
    });

    return { ok: true, patient_id: patientId };
  } catch (err) {
    // Anything unexpected (Sheet not found, no permission, Google outage)
    // comes back as a normal error result instead of crashing the caller.
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

// ---------------------------------------------------------------------------
// 3. Dashboard numbers
// ---------------------------------------------------------------------------
/**
 * Reads the Patients and Followups tabs and works out everything the
 * dashboard screen shows (spec section 3).
 *
 * "Open" below means a follow-up whose contact_successful is not "yes"
 * (blank, "no" and "partial" all count as still open).
 *
 * Only ACTIVE patients' follow-ups go into due soon, overdue, in trouble and
 * the overdue table. A patient marked inactive, deceased or
 * lost_to_follow_up never appears there, so nobody is asked to phone them or
 * their family. The success rate still counts every attempt that was made.
 *
 * @return {Object} { ok: true, total_active_patients, due_soon, overdue_count,
 *   in_trouble_count, contact_success_rate_30d, overdue_patients,
 *   generated_at } or { ok: false, error: "..." }
 */
function getDashboardData() {
  try {
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const patients = getRowsAsObjects_(getTab_(spreadsheet, CONFIG.PATIENTS_TAB));
    const followups = getRowsAsObjects_(getTab_(spreadsheet, CONFIG.FOLLOWUPS_TAB));

    // "Today" is the calendar date in the script's time zone
    // (Africa/Johannesburg, set in appsscript.json), not in UTC.
    const now = new Date();
    const today = toDayNumber_(now, Session.getScriptTimeZone());

    // Date cells in the Sheet come back as midnight in the SPREADSHEET's time
    // zone, so we read them in that zone to get the date the cell shows.
    const sheetTimeZone = spreadsheet.getSpreadsheetTimeZone();

    const result = buildDashboard_(patients, followups, today, sheetTimeZone);
    result.generated_at = now.toISOString();
    return result;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Does the counting. It gets plain lists of row objects and a "today" day
 * number, and touches no Google service, so the offline Node tests can run it
 * with made-up rows and any date they like.
 */
function buildDashboard_(patients, followups, today, sheetTimeZone) {
  // Look up patients by id, so each overdue row can show the name and phone.
  const patientsById = {};
  patients.forEach(function (p) {
    const id = cleanText_(p.patient_id);
    if (id) patientsById[id] = p;
  });

  const totalActive = patients.filter(isActive_).length;

  let dueSoon = 0;
  let overdue = 0;
  let inTrouble = 0;
  let attempts30d = 0;
  let successes30d = 0;
  const overdueRows = [];

  followups.forEach(function (f) {
    const successful = cleanText_(f.contact_successful).toLowerCase() === "yes";

    // Success rate: any follow-up whose contact was attempted in the last 30
    // days (today and 30 days ago both count), open or not.
    const attempted = toDayNumber_(f.contact_attempted_date, sheetTimeZone);
    if (attempted !== null) {
      const daysAgo = today - attempted;
      if (daysAgo >= 0 && daysAgo <= DASHBOARD.SUCCESS_RATE_WINDOW_DAYS) {
        attempts30d++;
        if (successful) successes30d++;
      }
    }

    // The three queues only look at open follow-ups with a scheduled date,
    // for patients who are active. A follow-up whose patient_id matches no
    // patient is left out too, because we can't tell if they are active.
    if (successful) return;
    const patient = patientsById[cleanText_(f.patient_id)];
    if (!patient || !isActive_(patient)) return;
    const scheduled = toDayNumber_(f.scheduled_date, sheetTimeZone);
    if (scheduled === null) return;
    const daysLate = today - scheduled; // negative means still in the future

    if (daysLate <= 0 && -daysLate <= DASHBOARD.DUE_SOON_DAYS) {
      dueSoon++;
    }
    if (daysLate > DASHBOARD.OVERDUE_AFTER_DAYS) {
      overdue++; // in-trouble follow-ups are counted here too
      const troubled = daysLate > DASHBOARD.IN_TROUBLE_AFTER_DAYS;
      if (troubled) inTrouble++;
      overdueRows.push({
        patient_id: cleanText_(f.patient_id),
        full_name: cleanText_(patient.full_name),
        primary_phone: cleanText_(patient.primary_phone),
        assigned_practitioner: cleanText_(patient.assigned_practitioner),
        followup_type: cleanText_(f.followup_type),
        scheduled_date: dayNumberToText_(scheduled),
        days_overdue: daysLate,
        tier: troubled ? "in_trouble" : "overdue",
      });
    }
  });

  // Most overdue first. Same number of days: sort by name so the order
  // doesn't jump around between page loads.
  overdueRows.sort(function (a, b) {
    if (b.days_overdue !== a.days_overdue) return b.days_overdue - a.days_overdue;
    return a.full_name < b.full_name ? -1 : a.full_name > b.full_name ? 1 : 0;
  });

  return {
    ok: true,
    total_active_patients: totalActive,
    due_soon: dueSoon,
    overdue_count: overdue,
    in_trouble_count: inTrouble,
    contact_success_rate_30d:
      attempts30d === 0 ? null : Math.round((successes30d / attempts30d) * 100),
    overdue_patients: overdueRows.slice(0, DASHBOARD.MAX_OVERDUE_ROWS),
    generated_at: null, // getDashboardData() fills this in
  };
}

// ---------------------------------------------------------------------------
// 4. Web entry points
// ---------------------------------------------------------------------------
/**
 * Google calls this automatically when someone sends an HTTP POST to the
 * deployed web app URL. The body must be JSON, for example:
 *   {"full_name":"Test Person","primary_phone":"0820000000"}
 */
function doPost(e) {
  let result;
  try {
    const body = e && e.postData ? e.postData.contents : "";
    if (!body) {
      result = { ok: false, error: "Empty request body. Send the patient as JSON." };
    } else {
      result = addPatient(JSON.parse(body));
    }
  } catch (err) {
    // JSON.parse throws when the body is not valid JSON.
    result = { ok: false, error: "Request body is not valid JSON: " + err.message };
  }
  return jsonOutput_(result);
}

/**
 * Google calls this automatically when someone opens the web app URL in a
 * browser, or sends it an HTTP GET (for example a fetch() from the dashboard
 * page). It returns the dashboard numbers as JSON. It takes no parameters.
 *
 * Browser note: the dashboard page will live on github.io, a different
 * website from script.google.com. Browsers only let a page read an answer
 * from another website if that website says so (this rule is called CORS).
 * Apps Script can't add that permission itself, but Google's own servers add
 * it to web app answers when access is set to "Anyone". The page must make a
 * plain GET with no extra headers, which is what fetch(url) does by default.
 */
function doGet(e) {
  return jsonOutput_(getDashboardData());
}

// ---------------------------------------------------------------------------
// 5. Editor tests
// ---------------------------------------------------------------------------
/**
 * Run this from the Apps Script editor (choose it in the function menu, press
 * Run). It adds one obviously fake patient and prints the result in the
 * Execution log. Delete the test rows from the Sheet afterwards if you like.
 */
function testAddPatient() {
  const fakePatient = {
    full_name: "TEST Fake Patient",
    date_of_birth: "1980-01-01",
    gender: "female",
    primary_phone: "0820000000",
    alternate_phone: "",
    next_of_kin_name: "TEST Fake Relative",
    next_of_kin_phone: "0830000000",
    physical_address: "1 Test Street, Testville",
    nearest_clinic: "Test Clinic",
    distance_to_clinic_km: 12,
    amputation_date: "2026-06-01",
    amputation_level: "transtibial",
    amputation_cause: "diabetes",
    assessment_date: "2026-09-01",
    fitting_date: "2026-11-01",
    consent_signed: "yes",
    consent_signed_date: "2026-08-15",
    consent_document_link: "",
    status: "active",
    assigned_practitioner: "TEST Practitioner",
  };
  const result = addPatient(fakePatient);
  Logger.log(JSON.stringify(result));
  return result;
}

/**
 * Run this from the Apps Script editor to see the dashboard numbers for the
 * Sheet as it is now. It reads only; nothing is written.
 */
function testGetDashboardData() {
  const result = getDashboardData();
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

// ---------------------------------------------------------------------------
// 6. Private helpers
// ---------------------------------------------------------------------------

/** True when a value is missing, null, or text made only of spaces. */
function isBlank_(value) {
  return value === undefined || value === null || String(value).trim() === "";
}

/** Finds a tab by name, or throws a clear error naming the missing tab. */
function getTab_(spreadsheet, tabName) {
  const sheet = spreadsheet.getSheetByName(tabName);
  if (!sheet) {
    throw new Error('Tab "' + tabName + '" was not found in the spreadsheet.');
  }
  return sheet;
}

/**
 * Adds one row to a tab, putting each value under the column whose header in
 * row 1 has the same name. Keys with no matching header are ignored, and
 * headers with no matching key get an empty cell. Reading the headers each
 * time means the code keeps working if someone reorders the columns.
 */
function appendByHeaders_(sheet, record) {
  const headers = getHeaders_(sheet);
  const row = headers.map(function (key) {
    return Object.prototype.hasOwnProperty.call(record, key) ? toCellValue_(record[key]) : "";
  });
  sheet.appendRow(row);
}

/**
 * Reads row 1 of a tab and returns the column names, trimmed, for example
 * ["patient_id", "full_name", ...]. This is the one place the code learns
 * which column is which, used for both writing (appendByHeaders_) and
 * reading (getRowsAsObjects_).
 */
function getHeaders_(sheet) {
  const lastColumn = sheet.getLastColumn();
  if (lastColumn === 0) {
    throw new Error('Tab "' + sheet.getName() + '" has no header row.');
  }
  return sheet
    .getRange(1, 1, 1, lastColumn)
    .getValues()[0]
    .map(function (header) {
      return String(header).trim();
    });
}

/**
 * Reads every row under the header row and turns each one into an object
 * keyed by column name, for example
 *   { patient_id: "81dc...", full_name: "DEMO Thandi Mokoena", ... }.
 * Completely empty rows are skipped. A header-only tab gives an empty list.
 * The whole tab is read in one call, which is much faster than cell by cell.
 */
function getRowsAsObjects_(sheet) {
  const headers = getHeaders_(sheet);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  const rows = [];
  values.forEach(function (cells) {
    const isEmpty = cells.every(function (cell) {
      return cell === "" || cell === null;
    });
    if (isEmpty) return;
    const record = {};
    headers.forEach(function (key, i) {
      if (key) record[key] = cells[i];
    });
    rows.push(record);
  });
  return rows;
}

/** True when a patient's status is "active" (capitals and spaces ignored). */
function isActive_(patient) {
  return cleanText_(patient.status).toLowerCase() === "active";
}

/** Wraps any result as a JSON web answer. Used by doGet and doPost. */
function jsonOutput_(result) {
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(
    ContentService.MimeType.JSON
  );
}

/**
 * Turns a cell value into plain text with no spaces at either end. A leading
 * apostrophe is removed in case one was typed into a plain text cell.
 */
function cleanText_(value) {
  if (value === undefined || value === null) return "";
  const text = String(value).trim();
  return text.charAt(0) === "'" ? text.slice(1).trim() : text;
}

/**
 * Turns a date into a "day number": how many whole days after 1 January 1970
 * it falls. Two dates can then be compared with simple subtraction, for
 * example (today - scheduled) is how many days late a follow-up is.
 *
 * It accepts the two shapes the Sheet gives us:
 *  - Text like "2025-07-10" (the Patients tab stores dates as text). Only the
 *    calendar date is used, so "2025-07-10" is always day 10 July.
 *  - A real date value (the Followups tab has date cells). This is turned
 *    into the calendar date it shows in timeZone, then into a day number.
 * Anything blank or unreadable gives null, which the counting code skips.
 */
function toDayNumber_(value, timeZone) {
  if (value === undefined || value === null || value === "") return null;

  let text;
  if (Object.prototype.toString.call(value) === "[object Date]") {
    if (isNaN(value.getTime())) return null;
    text = Utilities.formatDate(value, timeZone, "yyyy-MM-dd");
  } else {
    text = cleanText_(value);
  }

  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (match) {
    return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / 86400000;
  }

  // Any other written date (for example "10 July 2025"): let JavaScript read
  // it, then take the calendar date in timeZone.
  const parsed = new Date(text);
  if (isNaN(parsed.getTime())) return null;
  return toDayNumber_(parsed, timeZone);
}

/** The reverse of toDayNumber_: day number back to "YYYY-MM-DD" text. */
function dayNumberToText_(dayNumber) {
  return new Date(dayNumber * 86400000).toISOString().slice(0, 10);
}

/**
 * Prepares one value for a cell.
 *  - Text is trimmed and given a leading apostrophe ('), which tells Sheets
 *    "store this exactly as text". That keeps the leading 0 on phone numbers
 *    like 0820000000, and stops text that starts with = from being run as a
 *    formula (a known attack called formula injection).
 *  - Numbers and true/false are stored as they are.
 *  - Empty values become an empty cell.
 */
function toCellValue_(value) {
  if (value === undefined || value === null) return "";
  if (typeof value === "number" || typeof value === "boolean") return value;
  const text = String(value).trim();
  return text === "" ? "" : "'" + text;
}
