/**
 * Amputee Rehab Tracker Backend
 *
 * This is the server side of the tracker. It runs on Google's servers as a
 * standalone Apps Script project (not attached to the Sheet), opens the
 * client's Google Sheet by its ID, and writes new patients into it.
 *
 * What is in this file:
 *   CONFIG            settings for one client (which Sheet, which tabs)
 *   addPatient()      checks and saves one new patient, then writes an audit entry
 *   doPost()          the web address entry point: turns an HTTP POST into addPatient()
 *   testAddPatient()  a button you can run in the editor to try it with a fake patient
 *
 * Functions whose names end in an underscore (like toCellValue_) are private
 * helpers. Apps Script hides them from the editor's Run menu and they cannot
 * be called from the web, which keeps the list of runnable functions short.
 */

// ---------------------------------------------------------------------------
// 1. Settings for this client
// ---------------------------------------------------------------------------
// V1 uses one spreadsheet per client (spec section 5). To set up a new client,
// copy this project and change these four values.
const CONFIG = {
  SHEET_ID: "1z42VxojZPFofy5HY6wqLG_nEZ0CCPzHdRAD-ImCk_U8",
  PATIENTS_TAB: "Patients",
  AUDIT_TAB: "Audit Log",
  TENANT_NAME: "Demo Clinic",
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
// 3. Web entry point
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
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(
    ContentService.MimeType.JSON
  );
}

// ---------------------------------------------------------------------------
// 4. Editor test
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

// ---------------------------------------------------------------------------
// 5. Private helpers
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
  const lastColumn = sheet.getLastColumn();
  if (lastColumn === 0) {
    throw new Error('Tab "' + sheet.getName() + '" has no header row.');
  }
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  const row = headers.map(function (header) {
    const key = String(header).trim();
    return Object.prototype.hasOwnProperty.call(record, key) ? toCellValue_(record[key]) : "";
  });
  sheet.appendRow(row);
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
