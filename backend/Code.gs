/**
 * Amputee Rehab Tracker Backend
 *
 * This is the server side of the tracker. It runs on Google's servers as a
 * standalone Apps Script project (not attached to the Sheet), opens the
 * client's Google Sheet by its ID, and reads and writes patients there.
 *
 * Who may use it: every web request must carry a Google sign-in token, and
 * the email address inside that token must be on the Staff tab with
 * active "yes" (section 5). Requests without one are refused.
 *
 * What is in this file:
 *   CONFIG                  settings for one client (which Sheet, which tabs, sign-in)
 *   addPatient()            checks and saves one new patient (status active), then writes an audit entry
 *   addFollowup()           checks and saves one follow-up (a scheduled or logged contact)
 *   getPatient()            reads one patient and their whole follow-up history
 *   updatePatient()         checks and saves changes to one patient's details
 *   updateFollowup()        checks and saves changes to one follow-up
 *   logAgainstFollowup()    logs a call against a follow-up that is already planned
 *   addDevice()             saves one device (a prosthesis, walker, ...) for a patient
 *   updateDevice()          checks and saves changes to one device, keeping who fitted it
 *   getDevicesForPatient()  reads one patient's devices, newest fitted first
 *   getDashboardData()      reads both tabs and works out the dashboard numbers and lists
 *   getInsightsData()       works out the Insights page's chart numbers (counts only)
 *   getInsightsDrilldown()  lists the patients behind one number on the Insights page
 *   scheduleFollowups()     daily job: adds each active patient's five standard follow-ups
 *   checkAccess_()          checks the sign-in token and the Staff tab
 *   doPost()                web entry point: every request from the dashboard page
 *   doGet()                 web entry point for opening the URL in a browser: always refuses
 *   migrateTextDatesToRealDates()      editor button, run once: Patients dates become real dates
 *   migrateFollowupDatesToRealDates()  editor button, run once: Followups dates become real dates
 *   migrateAuditLogTimestamps()        editor button, run once: Audit Log timestamps become real dates
 *   migratePatientAmputationFields()   editor button, run once: amputation_level split into side and levels
 *   setupDevicesTab()                  editor button, run once: builds the Devices tab as a Table
 *   installDailyScheduleTrigger()      editor button: runs scheduleFollowups every day at 06:00
 *   removeDailyScheduleTrigger()       editor button: stops the daily run
 *   setupStaffTab()         editor button: creates the Staff tab and adds the owner
 *   testStaffAccess()       editor button: prints whether the owner is allowed in
 *   testAddPatient()        editor button: adds one fake patient
 *   testAddFollowup()       editor button: logs one fake follow-up for a TEST patient
 *   testGetDashboardData()  editor button: prints the dashboard numbers
 *   testGetInsightsData()   editor button: prints the Insights page numbers (last 90 days)
 *
 * How dates are stored: when a value is written to the Sheet, text shaped like
 * a date ("2026-12-18") or a UTC timestamp ("2026-12-18T07:30:00.000Z") is
 * saved as a real date cell, not as text (see toCellValue_ in section 9).
 * Real date cells sort, filter and show as dd/mm/yyyy in the Sheet.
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
  STAFF_TAB: "Staff",
  DEVICES_TAB: "Devices",
  TENANT_NAME: "Demo Clinic",

  // The OAuth client ID created in Google Cloud for the dashboard page (see
  // backend/DEPLOYMENT.md). It is not a secret: the dashboard page shows it to
  // every visitor. It must be the same value as GOOGLE_CLIENT_ID in shared.js.
  // While it is empty, every web request is refused.
  GOOGLE_CLIENT_ID: "237809060652-4spqkft3rmqr1raftalebbo6ktlpeap8.apps.googleusercontent.com",

  // The Google account that owns this project and the Sheet. It is always
  // allowed in, even if the Staff tab is missing, empty or edited by mistake,
  // so the owner can never lock themselves out. To change the owner, change
  // the code and redeploy.
  OWNER_EMAIL: "blossworkflows@gmail.com",
  OWNER_NAME: "Babalwa Bam",
};

// Columns of the Staff tab, in order. setupStaffTab() writes these headers.
const STAFF_HEADERS = ["email", "full_name", "role", "active", "added_at", "added_by"];

// Roles allowed in the Staff tab's role column. For now both roles may read
// the dashboard and add patients. The split comes later if a clinic needs it.
const STAFF_ROLES = ["admin", "staff"];

// Google's service that checks a sign-in token and returns what is inside it.
const TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";

// A Google sign-in token says who made it in its "iss" field. Google uses
// either of these two values.
const GOOGLE_ISSUERS = ["accounts.google.com", "https://accounts.google.com"];

// Dashboard rules, in days. Changing a number here changes the dashboard.
// Keep RECENTLY_DUE_LOOKBACK_DAYS equal to OVERDUE_AFTER_DAYS: if it is
// smaller, some late follow-ups show on no tile; if it is bigger, some show on
// two. Test 15 in backend/tests/dashboard.test.js fails if they differ.
const DASHBOARD = {
  DUE_SOON_DAYS: 7, // due soon: scheduled from today up to 7 days ahead
  RECENTLY_DUE_LOOKBACK_DAYS: 7, // recently due: scheduled 1 to 7 days ago
  OVERDUE_AFTER_DAYS: 7, // overdue: scheduled MORE than 7 days ago (spec section 4)
  CRITICAL_AFTER_DAYS: 21, // critical: scheduled MORE than 21 days ago
  SUCCESS_RATE_WINDOW_DAYS: 30, // success rate looks back 30 days, today included
  MAX_OVERDUE_ROWS: 50, // most rows the overdue table returns
};

// Fields the client must send. Everything else is optional for now.
const REQUIRED_FIELDS = ["full_name", "primary_phone"];

// The status addPatient gives a new patient when the caller sends none (the
// Add patient page never does). Only an "active" patient is counted on the
// dashboard and gets the five standard follow-ups from scheduleFollowups(),
// so a blank status would make a new patient invisible to both.
const NEW_PATIENT_STATUS = "active";

// Fields the server always fills itself. If the caller sends values for these,
// they are thrown away, so nobody can fake an id, a date or an author.
const SERVER_FILLED_FIELDS = ["patient_id", "created_at", "updated_at", "created_by"];

// Follow-ups (spec section 2, Tab 2). Fields addFollowup() needs every time.
const FOLLOWUP_REQUIRED_FIELDS = ["patient_id", "scheduled_date", "followup_type"];

// Follow-up fields the server always fills itself. Values sent by the caller
// are thrown away, so nobody can fake an id, a completion time or an author.
const FOLLOWUP_SERVER_FILLED_FIELDS = ["followup_id", "completed_at", "completed_by"];

// Follow-up fields updateFollowup() refuses with an error: its own id, and
// patient_id, so a follow-up can never be moved to another patient.
const FOLLOWUP_LOCKED_FIELDS = ["followup_id", "patient_id"];

// Who had the contact, and when. These are the clinical author of the
// follow-up's observations, so the server fills them once, when a contact
// is first logged on the row, and a later edit never changes them (who
// edited what, and when, is in the Audit Log). updateFollowup() drops them
// without an error if a caller sends them.
const FOLLOWUP_AUTHOR_FIELDS = ["completed_by", "completed_at"];

// The only fields updateFollowup() and logAgainstFollowup() write from what
// the caller sends. Anything else (apart from the two lists above) is refused.
const FOLLOWUP_EDITABLE_FIELDS = [
  "scheduled_date",
  "followup_type",
  "contact_attempted_date",
  "contact_successful",
  "contact_method",
  "socket_fit_ok",
  "device_in_use",
  "pain_reported",
  "skin_damage_reported",
  "action_needed",
  "notes_free_text",
];

// The fields that describe a contact. logAgainstFollowup() accepts these
// (plus notes), and when updateFollowup() changes one of them, its Audit Log
// line also says how the contact went.
const FOLLOWUP_CONTACT_FIELDS = [
  "contact_attempted_date",
  "contact_successful",
  "contact_method",
  "socket_fit_ok",
  "device_in_use",
  "pain_reported",
  "skin_damage_reported",
  "action_needed",
];

// What logAgainstFollowup() accepts: the details of one call, and nothing
// about which check-in it is (that comes from the row it is logged against).
const LOG_AGAINST_FIELDS = FOLLOWUP_CONTACT_FIELDS.concat(["notes_free_text"]);

// The allowed values for each follow-up field that has a dropdown on the
// Followups tab. These MUST match the tab's dropdowns: the tab rejects any
// other value, so addFollowup() checks them before writing anything.
const FOLLOWUP_CHOICES = {
  followup_type: ["week_2", "week_6", "month_3", "month_6", "year_1", "ad_hoc"],
  contact_successful: ["yes", "no", "partial"],
  contact_method: ["phone", "sms", "home_visit", "clinic_visit", "next_of_kin"],
  socket_fit_ok: ["yes", "no", "unknown"],
  device_in_use: ["yes", "no", "unknown"],
  pain_reported: ["yes", "no", "unknown"],
  skin_damage_reported: ["yes", "no", "unknown"],
  action_needed: [
    "none",
    "book_fitting_adjustment",
    "book_repair",
    "home_visit",
    "escalate_clinical",
  ],
};

// The allowed values for each Patients tab column that has a dropdown. These
// MUST match the tab's dropdowns (checked against the live Demo Clinic Sheet
// on 18 Dec 2026). addPatient() and updatePatient() check them before writing.
const PATIENT_CHOICES = {
  gender: ["female", "male", "other", "prefer not to say"],
  amputation_cause: [
    "diabetes",
    "trauma",
    "vascular",
    "congenital",
    "infection",
    "cancer",
    "other",
  ],
  consent_signed: ["yes", "no"],
  status: ["active", "inactive", "deceased", "lost_to_follow_up"],
};

// ---------------------------------------------------------------------------
// Amputation side and level (Session 13)
// ---------------------------------------------------------------------------
// Until Session 13 one column, amputation_level, held a single lower-case
// word ("transtibial", "bilateral"). It could not say which side, or what
// each side of a bilateral amputee had. Now three columns do:
//
//   amputation_side    Left, Right, Bilateral or Not recorded
//   amputation_level   the level. For a Bilateral patient, the RIGHT side.
//   second_side_level  only for a Bilateral patient: the LEFT side's level.
//                      Blank for everyone else (the server clears it when
//                      the side changes away from Bilateral).
//
// Unlike the other dropdowns, these values are saved exactly as written
// here, capitals and all, because the Sheet's dropdowns show them that way.
const AMPUTATION_SIDES = ["Left", "Right", "Bilateral", "Not recorded"];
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
const AMPUTATION_CHOICES = {
  amputation_side: AMPUTATION_SIDES,
  amputation_level: AMPUTATION_LEVELS,
  second_side_level: AMPUTATION_LEVELS,
};
// The side value that makes second_side_level apply.
const BILATERAL = "Bilateral";
// The answer for "we don't know yet". The migration uses it, and a nurse
// can choose it on the patient page.
const NOT_RECORDED = "Not recorded";

// The old single column keeps its values for the record (the V1 spec asks
// that nothing clinical is deleted), under this new header name. The
// migration renames it. Nothing writes to it any more: addPatient and
// updatePatient refuse it.
const LEGACY_AMPUTATION_COLUMN = "amputation_level_legacy";

// The old column's dropdown values. A caller still sending one of these as
// amputation_level (for example an old copy of the patient page) is refused
// with a message that says what to send instead, so the old shape can never
// be saved silently into the new column.
const LEGACY_AMPUTATION_VALUES = [
  "transtibial",
  "transfemoral",
  "bilateral",
  "upper limb",
  "other",
];

// ---------------------------------------------------------------------------
// Devices (Session 13)
// ---------------------------------------------------------------------------
// One row of the Devices tab is one device given to one patient: a
// prosthetic leg or arm, a walker, crutches or a wheelchair. A patient can
// have many over the years, so the tab is their device history. Columns, in
// order. setupDevicesTab() writes these headers.
const DEVICE_HEADERS = [
  "device_id",
  "patient_id",
  "device_type",
  "side",
  "level",
  "construction",
  "fitted_date",
  "fitted_by",
  "status",
  "status_reason",
  "status_change_date",
  "notes",
  "created_by",
  "created_at",
  "last_updated_by",
  "last_updated_at",
];

// The dropdown values for each device column that has one. Saved exactly as
// written here (see AMPUTATION_CHOICES). setupDevicesTab() gives the tab
// the same lists, so the Sheet and the server agree.
const DEVICE_CHOICES = {
  device_type: ["Prosthetic leg", "Prosthetic arm", "Walker", "Crutches", "Wheelchair", "Other"],
  side: ["Left", "Right", "Bilateral set", "Not applicable"],
  level: AMPUTATION_LEVELS.concat(["Not applicable"]),
  // Modular (a frame of standard parts) or exoskeletal (one hard shell).
  // It matters for recovery: the parts of a modular prosthesis can be
  // taken apart and fitted again (see "Why this exists" in README.md).
  construction: ["Modular", "Exoskeletal", "Not recorded"],
  status: [
    "Active",
    "Replacement needed",
    "Abandoned",
    "Recovered for recycling",
    "Decommissioned",
  ],
  status_reason: [
    "Socket no longer fits",
    "Damaged components",
    "Outgrew device",
    "Residual limb volume changed",
    "Skin damage or pain",
    "Patient deceased",
    "Not repairable",
    "Other",
    "Not applicable",
  ],
};

// What a new device starts as when the caller leaves these out.
const DEVICE_DEFAULTS = { status: "Active", status_reason: "Not applicable" };

// Fields addDevice() needs every time (patient_id comes as its own argument).
const DEVICE_REQUIRED_FIELDS = ["device_type", "fitted_date"];

// Calendar-day columns of the Devices tab, and moments in time.
const DEVICE_DATE_COLUMNS = {
  dates: ["fitted_date", "status_change_date"],
  timestamps: ["created_at", "last_updated_at"],
};

// Filled in by the server only. A caller's values for these are dropped
// without an error, so nobody can fake an id, an author or a time.
const DEVICE_SERVER_FILLED_FIELDS = [
  "device_id",
  "created_by",
  "created_at",
  "last_updated_by",
  "last_updated_at",
];

// updateDevice() refuses these with an error: the device's own id, and the
// patient it belongs to, so a device can never move to another patient.
const DEVICE_LOCKED_FIELDS = ["device_id", "patient_id"];

// Who fitted the device, and who first recorded it, and when. Like
// completed_by on a follow-up (FOLLOWUP_AUTHOR_FIELDS), they are the
// clinical signature on the record: a later edit never changes them, and
// updateDevice() drops them without an error if a caller sends them. Who
// made each edit is in last_updated_by and in the Audit Log.
const DEVICE_AUTHOR_FIELDS = ["fitted_by", "created_by", "created_at"];

// The only fields updateDevice() writes from what the caller sends.
// fitted_by, created_by and created_at are left out on purpose (see above).
const DEVICE_EDITABLE_FIELDS = [
  "device_type",
  "side",
  "level",
  "construction",
  "fitted_date",
  "status",
  "status_reason",
  "status_change_date",
  "notes",
];

// Column widths (in pixels) setupDevicesTab() gives the Devices tab, so
// every heading and its usual values can be read without dragging columns.
const DEVICE_COLUMN_WIDTHS = {
  device_id: 120,
  patient_id: 120,
  device_type: 140,
  side: 120,
  level: 230,
  construction: 120,
  fitted_date: 110,
  fitted_by: 210,
  status: 180,
  status_reason: 210,
  status_change_date: 150,
  notes: 260,
  created_by: 210,
  created_at: 160,
  last_updated_by: 210,
  last_updated_at: 160,
};

// The Patients tab column that holds a number (kilometres). It must be above
// 0, the same rule as the tab's own validation.
const PATIENT_DISTANCE_FIELD = "distance_to_clinic_km";

// Follow-up fields that must be a calendar date written as YYYY-MM-DD.
const FOLLOWUP_DATE_FIELDS = ["scheduled_date", "contact_attempted_date"];

// Which columns hold dates, per tab. The two migration functions (section 7)
// use these lists. "dates" are calendar days (shown as 18/12/2026);
// "timestamps" are moments in time (shown as 18/12/2026 09:30:00).
const PATIENT_DATE_COLUMNS = {
  dates: [
    "date_of_birth",
    "amputation_date",
    "assessment_date",
    "fitting_date",
    "consent_signed_date",
  ],
  timestamps: ["created_at", "updated_at"],
};
const FOLLOWUP_DATE_COLUMNS = {
  dates: ["scheduled_date", "contact_attempted_date"],
  timestamps: ["completed_at"],
};
const AUDIT_DATE_COLUMNS = {
  dates: [],
  timestamps: ["timestamp"],
};

// The five follow-ups every fitted patient gets (spec section 4): the type,
// and how many days after fitting_date it is due. scheduleFollowups()
// creates them. Each type must be one of FOLLOWUP_CHOICES.followup_type.
const STANDARD_FOLLOWUPS = [
  { type: "week_2", days_after_fitting: 14 },
  { type: "week_6", days_after_fitting: 42 },
  { type: "month_3", days_after_fitting: 90 },
  { type: "month_6", days_after_fitting: 180 },
  { type: "year_1", days_after_fitting: 365 },
];

// The daily scheduling run (section 4a).
const SCHEDULE = {
  FUNCTION_NAME: "scheduleFollowups", // the function the daily trigger calls
  // Google starts a daily trigger at a moment it picks inside the hour, so
  // 6 means "between 06:00 and 07:00", in the script's time zone
  // (Africa/Johannesburg, set in appsscript.json).
  HOUR: 6,
  // How long a run waits for another run (the trigger, or someone pressing
  // Run in the editor at the same moment) to finish before giving up.
  LOCK_WAIT_MS: 30000,
  // A standard follow-up whose date is MORE than this many days before today
  // is left out, on every run: for a patient fitted long ago (or whose
  // fitting_date was typed in late), calls that are months past are not
  // worth putting on the list. One exactly 30 days ago is still added.
  LEAVE_OUT_PAST_DUE_AFTER_DAYS: 30,
};

// Text shapes that are written to the Sheet as real dates (see toCellValue_).
// How long logAgainstFollowup waits for the script lock (another save or the
// daily scheduling run) before giving up, in milliseconds.
const LOG_AGAINST_LOCK_WAIT_MS = 10000;

const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T.*Z$/;

// How date cells are shown in the Sheet. This is the South African order
// (day/month/year), the same one the Sheet's en_GB locale uses.
const DATE_FORMAT = "dd/mm/yyyy";
const TIMESTAMP_FORMAT = "dd/mm/yyyy hh:mm:ss";

// Sheets counts dates as days since 30 December 1899. 1 January 1970 (day 0
// for JavaScript) is day 25569 in that count.
const SHEETS_EPOCH_OFFSET_DAYS = 25569;

// ---------------------------------------------------------------------------
// 2. Add a patient
// ---------------------------------------------------------------------------
/**
 * Saves one new patient to the Patients tab and records it in the Audit Log.
 *
 * The rules:
 *  - full_name and primary_phone are required.
 *  - patient_id, created_at, updated_at and created_by are filled in by the
 *    server. Values the caller sends for them are thrown away, so nobody can
 *    fake an id, a date or an author.
 *  - status starts as "active" when the caller sends none (NEW_PATIENT_STATUS).
 *  - Every other field must be a column on the Patients tab. A field that is
 *    not (a typo such as next_of_kin for next_of_kin_name) is refused, so a
 *    value can never be dropped without anyone noticing.
 *  - A field sent empty is left out, so its cell stays empty.
 *  - Values are tidied and checked the same way as in updatePatient
 *    (tidyPatientValue_, checkPatientValues_, checkSecondSide_).
 *
 * @param {Object} patientData  Keys are Patients tab column names, for example
 *                              { full_name: "...", primary_phone: "..." }.
 * @param {string} actorEmail   Who is adding the patient: the signed-in staff
 *                              member's email from checkAccess_(). Left out
 *                              when run from the editor, where the owner's
 *                              email is used instead.
 * @return {Object} { ok: true, patient_id: "..." } or { ok: false, error: "..." }
 */
function addPatient(patientData, actorEmail) {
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

    // Step 3: copy the caller's fields, tidied, leaving out the server-filled
    // ones and any field sent empty.
    const record = {};
    const fields = Object.keys(patientData).filter(function (key) {
      return SERVER_FILLED_FIELDS.indexOf(key) === -1;
    });
    for (let i = 0; i < fields.length; i++) {
      const tidied = tidyPatientValue_(fields[i], patientData[fields[i]]);
      if (tidied.error) return { ok: false, error: tidied.error };
      if (tidied.value !== "") record[fields[i]] = tidied.value;
    }

    // Step 3b: dropdown values, dates and the distance must be valid.
    const valueProblem =
      checkPatientValues_(record) || checkSecondSide_(record, cleanText_(record.amputation_side));
    if (valueProblem) return { ok: false, error: valueProblem };

    // Step 4: open the client's spreadsheet. Every field must be a column on
    // the Patients tab (checked before anything is written).
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const patientsSheet = getTab_(spreadsheet, CONFIG.PATIENTS_TAB);
    const auditSheet = getTab_(spreadsheet, CONFIG.AUDIT_TAB);
    const headers = getHeaders_(patientsSheet);
    const unknown = Object.keys(record).filter(function (field) {
      return headers.indexOf(field) === -1;
    });
    if (unknown.length > 0) {
      return {
        ok: false,
        error: "Not a column on the Patients tab: " + unknown.join(", ") + ".",
      };
    }

    // Step 5: the server-filled fields, and the starting status.
    const now = new Date().toISOString(); // e.g. 2026-12-17T14:05:09.123Z (UTC time)
    // The web app runs as the owner, so Session would always give the
    // owner's email. The signed-in person's email comes in as actorEmail.
    const userEmail = actorEmail || Session.getEffectiveUser().getEmail();
    const patientId = Utilities.getUuid();
    if (isBlank_(record.status)) record.status = NEW_PATIENT_STATUS;
    record.patient_id = patientId;
    record.created_at = now;
    record.updated_at = now;
    record.created_by = userEmail;

    // Step 6: write the patient row, then the audit row. The audit row names
    // who added the patient, never their details.
    appendByHeaders_(patientsSheet, record);
    appendByHeaders_(auditSheet, {
      timestamp: now,
      user_email: userEmail,
      action: "create_patient",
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

/**
 * Tidies one value sent for a Patients field, the same way for addPatient
 * and updatePatient. Returns { value } or { error }.
 *  - Anything that is not text or a number (a list, an object) is refused.
 *  - An empty value (nothing, or only spaces) becomes "".
 *  - The distance keeps its number. Every other number becomes text, so a
 *    phone number sent as a number keeps its digits as text (the leading 0
 *    is the caller's to send).
 *  - Text is trimmed.
 */
function tidyPatientValue_(field, value) {
  if (value !== null && value !== undefined && typeof value === "object") {
    return { error: field + " must be text or a number." };
  }
  if (isBlank_(value)) return { value: "" };
  if (field === PATIENT_DISTANCE_FIELD) return { value: value };
  return { value: String(value).trim() };
}

// ---------------------------------------------------------------------------
// 3. Add a follow-up
// ---------------------------------------------------------------------------
/**
 * Saves one follow-up to the Followups tab and records it in the Audit Log.
 *
 * A follow-up row is one contact with a patient: either one still planned
 * (only scheduled_date filled in) or one that was tried (contact_successful
 * filled in). The dashboard's "Called" and "Attempted" buttons send a row of
 * the second kind, with the same patient_id, followup_type and scheduled_date
 * as the overdue row they were pressed on. When contact_successful is "yes",
 * that closes the planned contact (see buildDashboard_ in section 4).
 *
 * @param {Object} followupData  Keys are Followups tab column names, for example
 *   { patient_id: "...", scheduled_date: "2026-12-04", followup_type: "week_2",
 *     contact_successful: "yes", contact_method: "phone",
 *     contact_attempted_date: "2026-12-18" }.
 *   Dates must be written as YYYY-MM-DD.
 * @param {string} actorEmail  The signed-in staff member's email. Left out
 *   when run from the editor, where the owner's email is used instead.
 * @return {Object} { ok: true, followup_id, contact_logged } (plus format_note
 *   when the row was saved but a date display format could not be set), or
 *   { ok: false, error }
 */
function addFollowup(followupData, actorEmail) {
  try {
    // Step 1: make sure we were given an object.
    if (!followupData || typeof followupData !== "object" || Array.isArray(followupData)) {
      return { ok: false, error: "followupData must be an object with follow-up fields." };
    }

    // Step 2: required fields.
    const missing = FOLLOWUP_REQUIRED_FIELDS.filter(function (field) {
      return isBlank_(followupData[field]);
    });
    if (missing.length > 0) {
      return { ok: false, error: "Missing required field(s): " + missing.join(", ") + "." };
    }

    // Step 3: copy the caller's fields, dropping the ones only the server fills.
    const record = {};
    Object.keys(followupData).forEach(function (key) {
      if (FOLLOWUP_SERVER_FILLED_FIELDS.indexOf(key) === -1) {
        record[key] = followupData[key];
      }
    });
    record.patient_id = cleanText_(record.patient_id);

    // Step 4: dropdown fields must hold one of the allowed values. Capitals
    // and spaces are tidied first, so " Yes" is saved as "yes".
    const choiceProblem = checkChoices_(record, FOLLOWUP_CHOICES);
    if (choiceProblem) return { ok: false, error: choiceProblem };

    // Step 5: date fields must be real calendar dates written as YYYY-MM-DD.
    const dateProblem = checkFollowupDates_(record);
    if (dateProblem) return { ok: false, error: dateProblem };

    // Step 6: a logged contact needs the day it was tried, or the 30-day
    // success rate (which counts by contact_attempted_date) would miss it.
    const contactLogged = !isBlank_(record.contact_successful);
    if (contactLogged && isBlank_(record.contact_attempted_date)) {
      return {
        ok: false,
        error: "contact_attempted_date is required when contact_successful is filled in.",
      };
    }

    // Step 7: the patient must exist.
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const patientsSheet = getTab_(spreadsheet, CONFIG.PATIENTS_TAB);
    if (!patientExists_(patientsSheet, record.patient_id)) {
      return {
        ok: false,
        error:
          "No patient with patient_id " + record.patient_id + " was found on the Patients tab.",
      };
    }

    // Step 8: server-filled fields.
    const now = new Date().toISOString();
    const userEmail = actorEmail || Session.getEffectiveUser().getEmail();
    const followupId = Utilities.getUuid();
    record.followup_id = followupId;
    record.completed_at = contactLogged ? now : "";
    record.completed_by = contactLogged ? userEmail : "";

    // Step 9: write the follow-up row, then the audit row.
    const followupsSheet = getTab_(spreadsheet, CONFIG.FOLLOWUPS_TAB);
    const auditSheet = getTab_(spreadsheet, CONFIG.AUDIT_TAB);
    const formatNote = appendRowKeepingTable_(spreadsheet, followupsSheet, record, "followup_id");
    appendByHeaders_(auditSheet, {
      timestamp: now,
      user_email: userEmail,
      action: "create_followup",
      patient_id: record.patient_id,
      tab_affected: CONFIG.FOLLOWUPS_TAB,
      details:
        "addFollowup " +
        record.followup_type +
        " (" +
        CONFIG.TENANT_NAME +
        "): " +
        describeContactResult_(record.contact_successful),
    });

    const answer = { ok: true, followup_id: followupId, contact_logged: contactLogged };
    if (formatNote) answer.format_note = formatNote;
    return answer;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * The end of the Audit Log line for addFollowup, in words. Only "yes" is a
 * completed contact: "no" and "partial" were tried but did not get through,
 * so they are called attempted contacts.
 */
function describeContactResult_(contactSuccessful) {
  const wording = {
    yes: "logged as a completed contact, reached",
    no: "logged as an attempted contact, no answer",
    partial: "logged as an attempted contact, partly reached",
  };
  return wording[contactSuccessful] || "scheduled only, no contact logged";
}

/**
 * Checks the follow-up date fields that have a value. Returns "" when each is
 * a real calendar date written as YYYY-MM-DD (and trims them in place), or a
 * message naming the first one that is not.
 */
function checkFollowupDates_(record) {
  for (let i = 0; i < FOLLOWUP_DATE_FIELDS.length; i++) {
    const field = FOLLOWUP_DATE_FIELDS[i];
    if (isBlank_(record[field])) continue;
    const text = cleanText_(record[field]);
    if (!parseIsoDay_(text)) {
      return field + " must be a date written as YYYY-MM-DD, for example 2026-12-18.";
    }
    record[field] = text;
  }
  return "";
}

/**
 * Checks every dropdown field that has a value. Returns "" when all are
 * allowed values (and tidies them to lower case in place), or a message
 * naming the first field that is not.
 */
function checkChoices_(record, choices) {
  const fields = Object.keys(choices);
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (isBlank_(record[field])) continue;
    const value = cleanText_(record[field]).toLowerCase();
    if (choices[field].indexOf(value) === -1) {
      return field + " must be one of: " + choices[field].join(", ") + ".";
    }
    record[field] = value;
  }
  return "";
}

/**
 * True when the Patients tab has a row with this patient_id. Reads only the
 * patient_id column, in one call.
 */
function patientExists_(patientsSheet, patientId) {
  if (!patientId) return false;
  const index = getHeaders_(patientsSheet).indexOf("patient_id");
  if (index === -1) throw new Error('Tab "Patients" has no patient_id column.');
  const lastRow = patientsSheet.getLastRow();
  if (lastRow < 2) return false;
  const ids = patientsSheet.getRange(2, index + 1, lastRow - 1, 1).getValues();
  return ids.some(function (row) {
    return cleanText_(row[0]) === patientId;
  });
}

// ---------------------------------------------------------------------------
// 3a. Read one patient (the patient record page)
// ---------------------------------------------------------------------------
/**
 * Reads one patient and every follow-up row for them, for the patient record
 * page (patient.html). Writes a "view_patient" row to the Audit Log, because
 * the V1 spec (section 2, Tab 3) asks for every read of patient data to be
 * logged: opening a record shows a person's health details.
 *
 * Dates travel to the page as text, so they cannot shift by a day on the way:
 *   calendar days (date_of_birth, scheduled_date, ...)  "2026-12-18"
 *   moments in time (created_at, completed_at, ...)     "2026-12-18T07:30:00.000Z"
 *
 * @param {string} patientId   The patient_id to read.
 * @param {string} actorEmail  The signed-in staff member's email. Left out
 *   when run from the editor, where the owner's email is used instead.
 * @return {Object} { ok: true, patient, staff_emails, devices_tab_missing }
 *   where patient has every Patients tab column plus "followups": that
 *   patient's follow-up rows, newest scheduled date first, and "devices":
 *   their rows of the Devices tab, newest fitted date first (see
 *   getDevicesForPatient). staff_emails lists the active staff, for the Add
 *   device form. Or { ok: false, error }.
 */
function getPatient(patientId, actorEmail) {
  try {
    const id = cleanText_(patientId);
    if (!id) return { ok: false, error: "patient_id is required." };

    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const timeZone = spreadsheet.getSpreadsheetTimeZone();
    const found = getRowsAsObjects_(getTab_(spreadsheet, CONFIG.PATIENTS_TAB)).filter(function (p) {
      return cleanText_(p.patient_id) === id;
    })[0];
    if (!found) return patientNotFound_(id);

    const followups = getRowsAsObjects_(getTab_(spreadsheet, CONFIG.FOLLOWUPS_TAB))
      .filter(function (f) {
        return cleanText_(f.patient_id) === id;
      })
      .map(function (f) {
        return rowForPage_(f, FOLLOWUP_DATE_COLUMNS, timeZone);
      });
    sortFollowupsNewestFirst_(followups);

    const devices = getDevicesForPatient(id);
    if (!devices.ok) return devices;

    const patient = rowForPage_(found, PATIENT_DATE_COLUMNS, timeZone);
    patient.followups = followups;
    patient.devices = devices.devices;

    // Only the fact of the read goes in the log, never the details shown.
    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: new Date().toISOString(),
      user_email: actorEmail || Session.getEffectiveUser().getEmail(),
      action: "view_patient",
      patient_id: id,
      tab_affected: CONFIG.PATIENTS_TAB + ", " + CONFIG.FOLLOWUPS_TAB,
      details:
        "getPatient (" +
        CONFIG.TENANT_NAME +
        "): opened the patient record with " +
        followups.length +
        " follow-up" +
        (followups.length === 1 ? "" : "s") +
        " and " +
        plural_(devices.devices.length, "device"),
    });

    // staff_emails is the list the Add device form's "Fitted by" dropdown
    // offers (only active staff can be named as the fitter).
    return {
      ok: true,
      patient: patient,
      staff_emails: activeStaffEmails_(spreadsheet),
      devices_tab_missing: devices.devices_tab_missing,
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Sorts follow-ups so the newest scheduled date comes first. Rows with the
 * same scheduled date (a planned contact and the calls logged against it)
 * are put newest call first. Rows with no scheduled date go last.
 *
 * The dates are compared as text. That works because they are all written
 * the same way ("2026-12-18", or "2026-12-18T07:30:00.000Z" for moments),
 * where text order is date order.
 */
function sortFollowupsNewestFirst_(followups) {
  const keys = ["scheduled_date", "contact_attempted_date", "completed_at"];
  followups.sort(function (a, b) {
    for (let i = 0; i < keys.length; i++) {
      const x = String(a[keys[i]] || "");
      const y = String(b[keys[i]] || "");
      if (x !== y) {
        if (x === "") return 1; // blanks after everything else
        if (y === "") return -1;
        return x < y ? 1 : -1; // larger (later) date first
      }
    }
    return 0;
  });
}

// ---------------------------------------------------------------------------
// 3b. Edit one patient's details
// ---------------------------------------------------------------------------
/**
 * Saves changes to one patient's details on the Patients tab and records
 * which fields changed in the Audit Log. Used by the Edit buttons on the
 * patient record page.
 *
 * Only the cells that really change are written, plus updated_at. Writing
 * cell by cell (not the whole row) means two people editing different
 * fields of the same patient at the same time cannot undo each other's
 * work. If they change the SAME field, the later save wins.
 *
 * The rules:
 *  - patient_id, created_at, created_by and updated_at are filled in by the
 *    server and cannot be changed. A request that tries is refused.
 *  - Every field must be a column on the Patients tab.
 *  - full_name and primary_phone cannot be emptied.
 *  - Dropdown fields must hold one of the tab's dropdown values, dates must
 *    be written as YYYY-MM-DD, and distance_to_clinic_km must be above 0.
 *  - The amputation fields follow checkAmputationValues_: the old single
 *    amputation_level values and the amputation_level_legacy column are
 *    refused. second_side_level is only for a Bilateral side, and when
 *    amputation_side changes away from Bilateral the saved second side is
 *    cleared in the same save (the Audit Log row names both fields).
 *  - Sending a field with an empty value ("") empties that cell.
 *
 * @param {string} patientId   The patient to change.
 * @param {Object} changes     Column names and their new values, for example
 *                             { full_name: "Thandi Mokoena", status: "inactive" }.
 * @param {string} actorEmail  The signed-in staff member's email. Left out
 *   when run from the editor, where the owner's email is used instead.
 * @return {Object} { ok: true, changed_fields, patient } (plus format_note
 *   when the cells were saved but a date display format could not be set),
 *   where patient is the row as getPatient would show it, without
 *   follow-ups. Or { ok: false, error }.
 */
function updatePatient(patientId, changes, actorEmail) {
  try {
    // Step 1: the request's shape.
    const id = cleanText_(patientId);
    if (!id) return { ok: false, error: "patient_id is required." };
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      return { ok: false, error: "changes must be an object of column names and new values." };
    }
    const fields = Object.keys(changes);
    if (fields.length === 0) {
      return { ok: false, error: "changes is empty: send at least one field to change." };
    }

    // Step 2: fields only the server may set.
    const locked = fields.filter(function (field) {
      return SERVER_FILLED_FIELDS.indexOf(field) !== -1;
    });
    if (locked.length > 0) {
      return {
        ok: false,
        error:
          "These fields are filled in by the server and cannot be changed: " +
          locked.join(", ") +
          ".",
      };
    }

    // Step 3: every field must be a column on the tab.
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const sheet = getTab_(spreadsheet, CONFIG.PATIENTS_TAB);
    const headers = getHeaders_(sheet);
    const unknown = fields.filter(function (field) {
      return headers.indexOf(field) === -1;
    });
    if (unknown.length > 0) {
      return {
        ok: false,
        error: "Not a column on the Patients tab: " + unknown.join(", ") + ".",
      };
    }

    // Step 4: tidy the new values (see tidyPatientValue_). An empty value
    // stays in, as "", because here it means "empty this cell".
    const record = {};
    for (let i = 0; i < fields.length; i++) {
      const tidied = tidyPatientValue_(fields[i], changes[fields[i]]);
      if (tidied.error) return { ok: false, error: tidied.error };
      record[fields[i]] = tidied.value;
    }

    // Step 5: required fields stay filled, and every value must be allowed.
    const emptied = REQUIRED_FIELDS.filter(function (field) {
      return record[field] === "";
    });
    if (emptied.length > 0) {
      return { ok: false, error: "These fields cannot be left empty: " + emptied.join(", ") + "." };
    }
    const valueProblem = checkPatientValues_(record);
    if (valueProblem) return { ok: false, error: valueProblem };

    // Step 6: find the patient's row.
    const rowNumber = findRowNumber_(sheet, headers, "patient_id", id);
    if (!rowNumber) return patientNotFound_(id);
    const timeZone = spreadsheet.getSpreadsheetTimeZone();
    const before = rowForPage_(
      rowValuesAsObject_(sheet, headers, rowNumber),
      PATIENT_DATE_COLUMNS,
      timeZone
    );

    // Step 6b: second_side_level only goes with a Bilateral side. When the
    // side changes away from Bilateral, the saved second side is cleared in
    // the same save, so it can never describe a side the patient no
    // longer has.
    const sideAfter =
      fields.indexOf("amputation_side") !== -1
        ? record.amputation_side
        : cleanText_(before.amputation_side);
    const sideProblem = checkSecondSide_(record, sideAfter);
    if (sideProblem) return { ok: false, error: sideProblem };
    if (
      sideAfter !== BILATERAL &&
      fields.indexOf("second_side_level") === -1 &&
      !isBlank_(before.second_side_level)
    ) {
      record.second_side_level = "";
      fields.push("second_side_level");
    }

    // Step 7: keep only the fields whose value really changes.
    const changed = fields.filter(function (field) {
      return String(before[field]) !== String(record[field]);
    });
    if (changed.length === 0) {
      return { ok: true, changed_fields: [], patient: before };
    }

    // Step 8: write the changed cells and updated_at, then save them.
    const now = new Date().toISOString();
    const userEmail = actorEmail || Session.getEffectiveUser().getEmail();
    record.updated_at = now;
    const toWrite = changed.concat(headers.indexOf("updated_at") === -1 ? [] : ["updated_at"]);
    toWrite.forEach(function (field) {
      sheet
        .getRange(rowNumber, headers.indexOf(field) + 1, 1, 1)
        .setValues([[toCellValue_(record[field], timeZone)]]);
    });
    // Save the values on their own, before the log row and any formatting,
    // so a later refusal cannot undo them (see runDateMigration_).
    try {
      SpreadsheetApp.flush();
    } catch (err) {
      return {
        ok: false,
        error:
          "Nothing was changed, because Google Sheets refused the update: " +
          (err && err.message ? err.message : err),
      };
    }

    // Step 9: the audit row names the fields, never the values (the log is
    // read by more people than the record, and must not copy health details).
    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: now,
      user_email: userEmail,
      action: "update_patient",
      patient_id: id,
      tab_affected: CONFIG.PATIENTS_TAB,
      details: "updatePatient (" + CONFIG.TENANT_NAME + "): changed " + changed.join(", "),
    });

    // Step 10: date cells show as dd/mm/yyyy, updated_at as a timestamp.
    const formatNote = formatWrittenCells_(
      sheet,
      headers,
      rowNumber,
      toWrite,
      PATIENT_DATE_COLUMNS,
      []
    );

    const answer = {
      ok: true,
      changed_fields: changed,
      patient: rowForPage_(
        rowValuesAsObject_(sheet, headers, rowNumber),
        PATIENT_DATE_COLUMNS,
        timeZone
      ),
    };
    if (formatNote) answer.format_note = formatNote;
    return answer;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

// ---------------------------------------------------------------------------
// 3c. Edit one follow-up
// ---------------------------------------------------------------------------
/**
 * Saves changes to one follow-up on the Followups tab and records which
 * fields changed in the Audit Log. It works the same way as updatePatient:
 * only the cells that really change are written, and the log names the
 * fields, never their values.
 *
 * The rules:
 *  - followup_id and patient_id cannot be changed. A request that tries is
 *    refused.
 *  - completed_by and completed_at cannot be changed either: they say who
 *    had the contact and observed the signs (the clinical author), not who
 *    last edited the row. If a caller sends them, they are dropped without
 *    an error and the rest of the request goes ahead.
 *  - Only the fields in FOLLOWUP_EDITABLE_FIELDS are accepted, and each must
 *    be a column on the Followups tab.
 *  - scheduled_date and followup_type cannot be emptied.
 *  - Dropdown fields must hold one of the allowed values, and dates must be
 *    written as YYYY-MM-DD.
 *  - A row with a contact result (contact_successful) must also have the day
 *    the contact was tried (contact_attempted_date), as in addFollowup.
 *  - completed_at and completed_by are filled with now and the signed-in
 *    person only when a contact is logged on a row that has none yet (for
 *    example a planned follow-up). After that an edit never overwrites
 *    them. They are emptied only if the change takes the contact result
 *    away. Who made each edit, and when, is the Audit Log row's user_email
 *    and timestamp.
 *
 * @param {string} followupId  The follow-up to change.
 * @param {Object} changes     Column names and their new values, for example
 *   { contact_successful: "yes", contact_attempted_date: "2026-12-18" }.
 * @param {string} actorEmail  The signed-in staff member's email. Left out
 *   when run from the editor, where the owner's email is used instead.
 * @return {Object} { ok: true, changed_fields, followup } (plus format_note
 *   when the cells were saved but a date display format could not be set),
 *   where followup is the row as getPatient would show it. Or { ok: false,
 *   error } (with code "not_found" for a followup_id that is not there).
 */
function updateFollowup(followupId, changes, actorEmail) {
  return updateFollowupRow_(followupId, changes, actorEmail, { source: "updateFollowup" });
}

/**
 * Logs one call against a follow-up that is already on the Followups tab,
 * instead of adding a second follow-up for the same check-in. The patient
 * page's "Log against existing" button sends this.
 *
 *  - When the follow-up has no contact logged yet (it is only planned), the
 *    call's details are written into that same row (through
 *    updateFollowupRow_, so it is checked and logged like updateFollowup).
 *    Notes already on the row are kept, with the new notes on a new line.
 *  - When a contact was already logged on that row (for example a "No
 *    answer" earlier), that row is left as it is, so its history is kept.
 *    The call is added as a new row with the same patient, type and
 *    scheduled date, which the dashboard counts as the same check-in.
 *
 * A script lock makes sure two people logging against the same follow-up at
 * the same moment cannot both write into it: the second one gets a new row.
 *
 * @param {string} followupId  The follow-up to log the call against.
 * @param {Object} contact     The call: contact_successful is required;
 *   contact_attempted_date (defaults to today), contact_method, notes and the
 *   other contact fields are optional. Nothing else is accepted.
 * @param {string} actorEmail  The signed-in staff member's email.
 * @return {Object} { ok: true, mode: "updated", followup_id, changed_fields,
 *   followup, contact_logged: true } or { ok: true, mode: "added",
 *   followup_id (the new row's), contact_logged: true }, or { ok: false, error }.
 */
function logAgainstFollowup(followupId, contact, actorEmail) {
  if (!contact || typeof contact !== "object" || Array.isArray(contact)) {
    return { ok: false, error: "contact must be an object with the call's details." };
  }
  const fields = Object.keys(contact);
  const notAllowed = fields.filter(function (field) {
    return LOG_AGAINST_FIELDS.indexOf(field) === -1;
  });
  if (notAllowed.length > 0) {
    return {
      ok: false,
      error:
        "logAgainstFollowup only takes the details of a call, not: " + notAllowed.join(", ") + ".",
    };
  }
  if (isBlank_(contact.contact_successful)) {
    return { ok: false, error: "contact_successful is required to log a call." };
  }
  const call = Object.assign({}, contact);
  if (isBlank_(call.contact_attempted_date)) {
    call.contact_attempted_date = toDayText_(new Date(), Session.getScriptTimeZone());
  }

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(LOG_AGAINST_LOCK_WAIT_MS)) {
    return { ok: false, error: "Another save was busy. Nothing was saved: please try again." };
  }
  try {
    const updated = updateFollowupRow_(followupId, call, actorEmail, {
      source: "logAgainstFollowup",
      prepare: function (before, record) {
        if (!isBlank_(before.contact_successful) || !isBlank_(before.contact_attempted_date)) {
          return "already_logged";
        }
        // Keep notes typed when the follow-up was planned.
        const oldNotes = cleanText_(before.notes_free_text);
        const newNotes = cleanText_(record.notes_free_text);
        if (oldNotes && newNotes) record.notes_free_text = oldNotes + "\n" + newNotes;
        else if (oldNotes) delete record.notes_free_text;
        return "";
      },
    });
    if (updated.ok) {
      return Object.assign({}, updated, {
        mode: "updated",
        followup_id: cleanText_(followupId),
        contact_logged: true,
      });
    }
    if (updated.code !== "already_logged") return updated;

    // The row already holds a contact: add the call as a new row for the
    // same check-in, so nothing already logged is overwritten.
    const target = updated.followup;
    const added = addFollowup(
      Object.assign({}, call, {
        patient_id: target.patient_id,
        followup_type: target.followup_type,
        scheduled_date: target.scheduled_date,
      }),
      actorEmail
    );
    return added.ok ? Object.assign({}, added, { mode: "added" }) : added;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Does the work for updateFollowup and logAgainstFollowup. options:
 *   source    the name written at the start of the Audit Log line
 *   prepare   optional function(before, record) called once the row is
 *             found, with the row as it is and the tidied new values. It may
 *             change record. Returning a non-empty code stops the update and
 *             comes back as { ok: false, code, followup: before }.
 */
function updateFollowupRow_(followupId, changes, actorEmail, options) {
  try {
    // Step 1: the request's shape.
    const id = cleanText_(followupId);
    if (!id) return { ok: false, error: "followup_id is required." };
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      return { ok: false, error: "changes must be an object of column names and new values." };
    }
    // completed_by and completed_at are dropped here, before anything else,
    // so a caller can never set who had the contact or when.
    const fields = Object.keys(changes).filter(function (field) {
      return FOLLOWUP_AUTHOR_FIELDS.indexOf(field) === -1;
    });
    if (fields.length === 0) {
      return { ok: false, error: "changes is empty: send at least one field to change." };
    }

    // Step 2: fields nobody may change this way, then anything that is not
    // on the list of editable fields.
    const locked = fields.filter(function (field) {
      return FOLLOWUP_LOCKED_FIELDS.indexOf(field) !== -1;
    });
    if (locked.length > 0) {
      return {
        ok: false,
        error: "These fields cannot be changed: " + locked.join(", ") + ".",
      };
    }
    const notEditable = fields.filter(function (field) {
      return FOLLOWUP_EDITABLE_FIELDS.indexOf(field) === -1;
    });
    if (notEditable.length > 0) {
      return {
        ok: false,
        error: "Not a follow-up field that can be changed: " + notEditable.join(", ") + ".",
      };
    }

    // Step 3: every field must be a column on the tab.
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const sheet = getTab_(spreadsheet, CONFIG.FOLLOWUPS_TAB);
    const headers = getHeaders_(sheet);
    const unknown = fields.filter(function (field) {
      return headers.indexOf(field) === -1;
    });
    if (unknown.length > 0) {
      return {
        ok: false,
        error: "Not a column on the Followups tab: " + unknown.join(", ") + ".",
      };
    }

    // Step 4: tidy the new values. Every follow-up field is text (or a date
    // written as text), so anything that is not text or a number is refused.
    const record = {};
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      const value = changes[field];
      if (value !== null && value !== undefined && typeof value === "object") {
        return { ok: false, error: field + " must be text." };
      }
      record[field] = isBlank_(value) ? "" : String(value).trim();
    }

    // Step 5: required fields stay filled, and every value must be allowed.
    const emptied = ["scheduled_date", "followup_type"].filter(function (field) {
      return record[field] === "";
    });
    if (emptied.length > 0) {
      return { ok: false, error: "These fields cannot be left empty: " + emptied.join(", ") + "." };
    }
    const valueProblem = checkChoices_(record, FOLLOWUP_CHOICES) || checkFollowupDates_(record);
    if (valueProblem) return { ok: false, error: valueProblem };

    // Step 6: find the follow-up's row.
    const rowNumber = findRowNumber_(sheet, headers, "followup_id", id);
    if (!rowNumber) {
      return {
        ok: false,
        code: "not_found",
        error: "No follow-up with followup_id " + id + " was found on the Followups tab.",
      };
    }
    const timeZone = spreadsheet.getSpreadsheetTimeZone();
    const before = rowForPage_(
      rowValuesAsObject_(sheet, headers, rowNumber),
      FOLLOWUP_DATE_COLUMNS,
      timeZone
    );
    if (options.prepare) {
      const stop = options.prepare(before, record);
      if (stop) return { ok: false, code: stop, followup: before };
    }

    // Step 7: a contact result needs the day it was tried, once the change
    // is applied.
    const after = Object.assign({}, before, record);
    if (!isBlank_(after.contact_successful) && isBlank_(after.contact_attempted_date)) {
      return {
        ok: false,
        error: "contact_attempted_date is required when contact_successful is filled in.",
      };
    }

    // Step 8: keep only the fields whose value really changes.
    const changed = Object.keys(record).filter(function (field) {
      return String(before[field]) !== String(record[field]);
    });
    if (changed.length === 0) {
      return { ok: true, changed_fields: [], followup: before };
    }

    // Step 9: who had the contact, and when (completed_by, completed_at).
    // They belong to whoever logged the contact, so they are filled only
    // when a contact is logged on a row that has none yet (for example a
    // planned follow-up), and an edit never overwrites them. They are
    // emptied only when the contact result itself is taken away, because
    // then there is no contact left to have an author. Who made each edit,
    // and when, is in the Audit Log row written below.
    const now = new Date().toISOString();
    const userEmail = actorEmail || Session.getEffectiveUser().getEmail();
    const contactChanged = changed.some(function (field) {
      return FOLLOWUP_CONTACT_FIELDS.indexOf(field) !== -1;
    });
    const toWrite = changed.slice();
    const authorValues = { completed_by: userEmail, completed_at: now };
    const loggedNow = !isBlank_(after.contact_successful);
    const resultTakenAway = changed.indexOf("contact_successful") !== -1 && !loggedNow;
    FOLLOWUP_AUTHOR_FIELDS.forEach(function (field) {
      if (headers.indexOf(field) === -1) return;
      if (loggedNow && isBlank_(before[field])) {
        record[field] = authorValues[field];
        toWrite.push(field);
      } else if (resultTakenAway && !isBlank_(before[field])) {
        record[field] = "";
        toWrite.push(field);
      }
    });

    // Step 10: write the cells, then save them on their own, before the log
    // row and any formatting, so a later refusal cannot undo them.
    toWrite.forEach(function (field) {
      sheet
        .getRange(rowNumber, headers.indexOf(field) + 1, 1, 1)
        .setValues([[toCellValue_(record[field], timeZone)]]);
    });
    try {
      SpreadsheetApp.flush();
    } catch (err) {
      return {
        ok: false,
        error:
          "Nothing was changed, because Google Sheets refused the update: " +
          (err && err.message ? err.message : err),
      };
    }

    // Step 11: the audit row names the fields, never the values.
    const type = cleanText_(after.followup_type);
    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: now,
      user_email: userEmail,
      action: "update_followup",
      patient_id: cleanText_(before.patient_id),
      tab_affected: CONFIG.FOLLOWUPS_TAB,
      details:
        options.source +
        " " +
        type +
        " (" +
        CONFIG.TENANT_NAME +
        "): changed " +
        changed.join(", ") +
        (contactChanged ? "; " + describeContactResult_(after.contact_successful) : ""),
    });

    // Step 12: date cells show as dd/mm/yyyy, completed_at as a timestamp.
    // Typed Table columns (the live Followups Table's scheduled_date) keep
    // their own format.
    const formatNote = formatWrittenCells_(
      sheet,
      headers,
      rowNumber,
      toWrite,
      FOLLOWUP_DATE_COLUMNS,
      typedColumnsOnTab_(spreadsheet, sheet)
    );

    const answer = {
      ok: true,
      changed_fields: changed,
      followup: rowForPage_(
        rowValuesAsObject_(sheet, headers, rowNumber),
        FOLLOWUP_DATE_COLUMNS,
        timeZone
      ),
    };
    if (formatNote) answer.format_note = formatNote;
    return answer;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Checks the Patients fields that have rules, for addPatient and
 * updatePatient. Returns "" when all is well (and tidies the values in
 * place: dropdown values to lower case, dates trimmed, the distance to a
 * number), or a message naming the first problem. Blank fields are skipped.
 */
function checkPatientValues_(record) {
  const choiceProblem = checkChoices_(record, PATIENT_CHOICES) || checkAmputationValues_(record);
  if (choiceProblem) return choiceProblem;

  const dateFields = PATIENT_DATE_COLUMNS.dates;
  for (let i = 0; i < dateFields.length; i++) {
    const field = dateFields[i];
    if (isBlank_(record[field])) continue;
    const text = cleanText_(record[field]);
    if (!parseIsoDay_(text)) {
      return field + " must be a date written as YYYY-MM-DD, for example 2026-12-18.";
    }
    record[field] = text;
  }

  if (!isBlank_(record[PATIENT_DISTANCE_FIELD])) {
    const km = Number(cleanText_(record[PATIENT_DISTANCE_FIELD]));
    if (!isFinite(km) || km <= 0) {
      return PATIENT_DISTANCE_FIELD + " must be a number of kilometres above 0, for example 12.5.";
    }
    record[PATIENT_DISTANCE_FIELD] = km;
  }
  return "";
}

/**
 * Checks the three amputation fields (see AMPUTATION_CHOICES), for
 * addPatient and updatePatient. Returns "" when all is well, or a message.
 *  - The old column (amputation_level_legacy) is refused: it is kept only
 *    as a record of what was there before Session 13.
 *  - An old single value in amputation_level ("transtibial", "bilateral",
 *    ...) is refused with a message that says what to send instead.
 *  - Each value must match a dropdown value exactly, capitals included.
 * Whether second_side_level is allowed depends on the side, which for an
 * edit may already be saved, so that rule is in checkSecondSide_.
 */
function checkAmputationValues_(record) {
  if (Object.prototype.hasOwnProperty.call(record, LEGACY_AMPUTATION_COLUMN)) {
    return (
      LEGACY_AMPUTATION_COLUMN +
      " keeps the amputation level as it was before the split, for the record, and cannot be " +
      "changed. Send amputation_side, amputation_level and second_side_level instead."
    );
  }
  const level = cleanText_(record.amputation_level);
  if (LEGACY_AMPUTATION_VALUES.indexOf(level) !== -1) {
    return (
      'amputation_level no longer takes the old single value "' +
      level +
      '". Send amputation_side (' +
      AMPUTATION_SIDES.join(", ") +
      ") and amputation_level from the detailed list, for example " +
      '"Transtibial (below knee)".'
    );
  }
  return checkExactChoices_(record, AMPUTATION_CHOICES);
}

/**
 * second_side_level is only for a patient whose amputation_side is
 * Bilateral. sideAfter is the side once the change is saved. Returns a
 * message when a level is sent for any other side, else "".
 */
function checkSecondSide_(record, sideAfter) {
  if (sideAfter === BILATERAL || isBlank_(record.second_side_level)) return "";
  return (
    'second_side_level is only for a patient whose amputation_side is "' +
    BILATERAL +
    '". Leave it empty, or set amputation_side to ' +
    BILATERAL +
    " in the same change."
  );
}

/**
 * Like checkChoices_, for dropdowns whose values keep their capitals
 * (AMPUTATION_CHOICES, DEVICE_CHOICES). Each value that is filled in must be
 * one of its list exactly, after trimming spaces. Returns "" (and trims the
 * values in place) or a message naming the first field that is not.
 */
function checkExactChoices_(record, choices) {
  const fields = Object.keys(choices);
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    if (isBlank_(record[field])) continue;
    const value = cleanText_(record[field]);
    if (choices[field].indexOf(value) === -1) {
      return field + " must be one of: " + choices[field].join("; ") + ".";
    }
    record[field] = value;
  }
  return "";
}

/**
 * Gives the cells just written in one row their display format: dd/mm/yyyy
 * for calendar days, dd/mm/yyyy hh:mm:ss for timestamps. columns says which
 * columns are which (PATIENT_DATE_COLUMNS or FOLLOWUP_DATE_COLUMNS). Blank
 * cells and text cells are left alone, and so are typedColumns: Table
 * columns with a type of their own, whose format Sheets does not let a
 * script change. The values are already saved when this runs, so a refusal
 * is caught and returned as a note instead of undoing them.
 */
function formatWrittenCells_(sheet, headers, rowNumber, fields, columns, typedColumns) {
  const byFormat = {};
  fields.forEach(function (field) {
    if (typedColumns.indexOf(field) !== -1) return;
    let format = "";
    if (columns.dates.indexOf(field) !== -1) format = DATE_FORMAT;
    if (columns.timestamps.indexOf(field) !== -1) format = TIMESTAMP_FORMAT;
    if (!format) return;
    const cell = sheet.getRange(rowNumber, headers.indexOf(field) + 1, 1, 1).getValues()[0][0];
    if (!isDate_(cell)) return;
    (byFormat[format] = byFormat[format] || []).push(
      columnLetter_(headers.indexOf(field) + 1) + rowNumber
    );
  });
  try {
    Object.keys(byFormat).forEach(function (format) {
      sheet.getRangeList(byFormat[format]).setNumberFormat(format);
    });
    SpreadsheetApp.flush();
    return "";
  } catch (err) {
    const note =
      "The changes were saved, but a date display format could not be set: " +
      (err && err.message ? err.message : err);
    Logger.log(note);
    return note;
  }
}

/** The answer for a patient_id that is not on the Patients tab. */
function patientNotFound_(patientId) {
  return {
    ok: false,
    code: "not_found",
    error: "No patient with patient_id " + patientId + " was found on the Patients tab.",
  };
}

/**
 * The Sheet row number (2 or more) of the first row whose idColumn holds id,
 * or 0 when there is none. Reads only that one column, in one call.
 */
function findRowNumber_(sheet, headers, idColumn, id) {
  const index = headers.indexOf(idColumn);
  if (index === -1) {
    throw new Error('Tab "' + sheet.getName() + '" has no ' + idColumn + " column.");
  }
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return 0;
  const ids = sheet.getRange(2, index + 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (cleanText_(ids[i][0]) === id) return i + 2;
  }
  return 0;
}

/** One row of a tab as an object keyed by column name. */
function rowValuesAsObject_(sheet, headers, rowNumber) {
  const cells = sheet.getRange(rowNumber, 1, 1, headers.length).getValues()[0];
  const record = {};
  headers.forEach(function (key, i) {
    if (key) record[key] = cells[i];
  });
  return record;
}

/**
 * Turns one row read from a tab into values that travel safely to the page
 * as JSON. columns says which columns are calendar days and which are
 * timestamps (PATIENT_DATE_COLUMNS or FOLLOWUP_DATE_COLUMNS).
 *  - A date cell in a calendar-day column becomes "2026-12-18": the day the
 *    Sheet shows. (Sending the Date itself would turn midnight in
 *    Johannesburg into 22:00 the day before in UTC, a day too early.)
 *  - Any other date cell becomes a UTC timestamp, "2026-12-18T07:30:00.000Z".
 *  - Numbers stay numbers. Everything else becomes trimmed text, without the
 *    apostrophe that keeps phone numbers as text in the Sheet.
 */
function rowForPage_(row, columns, timeZone) {
  const out = {};
  Object.keys(row).forEach(function (key) {
    const value = row[key];
    if (isDate_(value)) {
      out[key] =
        columns.dates.indexOf(key) !== -1
          ? Utilities.formatDate(value, timeZone, "yyyy-MM-dd")
          : value.toISOString();
    } else if (typeof value === "number") {
      out[key] = value;
    } else {
      out[key] = cleanText_(value);
    }
  });
  return out;
}

// ---------------------------------------------------------------------------
// 3d. Devices: add, change and read a patient's devices (Session 13)
// ---------------------------------------------------------------------------
/**
 * Saves one new device for a patient to the Devices tab and records it in
 * the Audit Log.
 *
 * The rules:
 *  - device_type and fitted_date are required. fitted_date is a date written
 *    as YYYY-MM-DD.
 *  - Dropdown fields must be one of DEVICE_CHOICES exactly.
 *  - status starts as "Active" and status_reason as "Not applicable" when
 *    they are left out.
 *  - fitted_by is who fitted the device. It defaults to the signed-in staff
 *    member, and must be an active member of the Staff tab.
 *  - device_id, created_by, created_at, last_updated_by and last_updated_at
 *    are filled by the server. Values sent for them are dropped.
 *  - The patient must exist.
 *
 * The row is written inside the Devices Table (appendRowKeepingTable_), so
 * it gets the Table's dropdowns, date columns and banding.
 *
 * @param {string} patientId   The patient the device belongs to.
 * @param {Object} deviceData  Devices tab column names and values, for
 *   example { device_type: "Prosthetic leg", side: "Left",
 *   level: "Transtibial (below knee)", construction: "Modular",
 *   fitted_date: "2026-11-04" }.
 * @param {string} actorEmail  The signed-in staff member's email. Left out
 *   when run from the editor, where the owner's email is used instead.
 * @return {Object} { ok: true, device_id, device } (plus format_note when
 *   the row was saved but a date display format could not be set), or
 *   { ok: false, error }.
 */
function addDevice(patientId, deviceData, actorEmail) {
  try {
    // Step 1: the request's shape.
    const id = cleanText_(patientId);
    if (!id) return { ok: false, error: "patient_id is required." };
    if (!deviceData || typeof deviceData !== "object" || Array.isArray(deviceData)) {
      return { ok: false, error: "device must be an object with device fields." };
    }

    // Step 2: copy the caller's fields, dropping the ones the server fills.
    // patient_id comes from its own argument, so a device cannot be filed
    // under a different patient by a second patient_id inside it.
    const record = {};
    const fields = Object.keys(deviceData).filter(function (field) {
      return DEVICE_SERVER_FILLED_FIELDS.indexOf(field) === -1 && field !== "patient_id";
    });
    const unknown = fields.filter(function (field) {
      return DEVICE_HEADERS.indexOf(field) === -1;
    });
    if (unknown.length > 0) {
      return { ok: false, error: "Not a column on the Devices tab: " + unknown.join(", ") + "." };
    }
    const tidyProblem = copyDeviceValues_(deviceData, fields, record);
    if (tidyProblem) return { ok: false, error: tidyProblem };
    Object.keys(DEVICE_DEFAULTS).forEach(function (field) {
      if (isBlank_(record[field])) record[field] = DEVICE_DEFAULTS[field];
    });

    // Step 3: required fields, then dropdown values and dates.
    const missing = ["patient_id"].concat(DEVICE_REQUIRED_FIELDS).filter(function (field) {
      return field === "patient_id" ? !id : isBlank_(record[field]);
    });
    if (missing.length > 0) {
      return { ok: false, error: "Missing required field(s): " + missing.join(", ") + "." };
    }
    const valueProblem = checkExactChoices_(record, DEVICE_CHOICES) || checkDeviceDates_(record);
    if (valueProblem) return { ok: false, error: valueProblem };

    // Step 4: the patient must exist, and fitted_by must be on the Staff tab.
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    if (!patientExists_(getTab_(spreadsheet, CONFIG.PATIENTS_TAB), id)) {
      return patientNotFound_(id);
    }
    const userEmail = actorEmail || Session.getEffectiveUser().getEmail();
    record.fitted_by = normaliseEmail_(isBlank_(record.fitted_by) ? userEmail : record.fitted_by);
    if (activeStaffEmails_(spreadsheet).indexOf(record.fitted_by) === -1) {
      return {
        ok: false,
        error: "fitted_by must be the email of an active member of the Staff tab.",
      };
    }

    // Step 5: server-filled fields. last_updated_by and last_updated_at
    // stay empty until the first change through updateDevice.
    const now = new Date().toISOString();
    const deviceId = Utilities.getUuid();
    record.device_id = deviceId;
    record.patient_id = id;
    record.created_by = normaliseEmail_(userEmail);
    record.created_at = now;

    // Step 6: write the device row inside the Table, then the audit row. The
    // audit row names the device, never its details.
    const devicesSheet = getTab_(spreadsheet, CONFIG.DEVICES_TAB);
    const formatNote = appendRowKeepingTable_(spreadsheet, devicesSheet, record, "device_id");
    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: now,
      user_email: userEmail,
      action: "create_device",
      patient_id: id,
      tab_affected: CONFIG.DEVICES_TAB,
      details: "addDevice (" + CONFIG.TENANT_NAME + "): device " + deviceId,
    });

    const answer = { ok: true, device_id: deviceId, device: record };
    if (formatNote) answer.format_note = formatNote;
    return answer;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Saves changes to one device on the Devices tab, for example marking it
 * "Replacement needed" because the socket no longer fits. It works like
 * updateFollowup: only the cells that really change are written, and the
 * Audit Log row names the fields that changed, never their values.
 *
 * The rules:
 *  - device_id and patient_id cannot be changed. A request that tries is
 *    refused.
 *  - fitted_by, created_by and created_at cannot be changed either: they are
 *    the clinical signature of whoever fitted and recorded the device. If a
 *    caller sends them (or last_updated_by and last_updated_at, which the
 *    server fills), they are dropped without an error.
 *  - Only the fields in DEVICE_EDITABLE_FIELDS are accepted.
 *  - device_type and fitted_date cannot be emptied, dropdown fields must be
 *    one of DEVICE_CHOICES exactly, and dates must be YYYY-MM-DD.
 *  - Every save that changes something sets last_updated_by (the signed-in
 *    person) and last_updated_at (now).
 *
 * @param {string} deviceId    The device to change.
 * @param {Object} changes     Column names and new values, for example
 *   { status: "Replacement needed", status_reason: "Socket no longer fits",
 *     status_change_date: "2026-12-20" }.
 * @param {string} actorEmail  The signed-in staff member's email. Left out
 *   when run from the editor, where the owner's email is used instead.
 * @return {Object} { ok: true, changed_fields, device } (plus format_note),
 *   or { ok: false, error } (with code "not_found" for an unknown device_id).
 */
function updateDevice(deviceId, changes, actorEmail) {
  try {
    // Step 1: the request's shape.
    const id = cleanText_(deviceId);
    if (!id) return { ok: false, error: "device_id is required." };
    if (!changes || typeof changes !== "object" || Array.isArray(changes)) {
      return { ok: false, error: "changes must be an object of column names and new values." };
    }

    // Step 2: refuse the two fields that say which device and whose it is,
    // drop the signature and server-filled fields, and refuse anything else
    // that is not on the list of editable fields.
    const locked = Object.keys(changes).filter(function (field) {
      return DEVICE_LOCKED_FIELDS.indexOf(field) !== -1;
    });
    if (locked.length > 0) {
      return { ok: false, error: "These fields cannot be changed: " + locked.join(", ") + "." };
    }
    const fields = Object.keys(changes).filter(function (field) {
      return (
        DEVICE_AUTHOR_FIELDS.indexOf(field) === -1 &&
        DEVICE_SERVER_FILLED_FIELDS.indexOf(field) === -1
      );
    });
    if (fields.length === 0) {
      return { ok: false, error: "changes is empty: send at least one field to change." };
    }
    const notEditable = fields.filter(function (field) {
      return DEVICE_EDITABLE_FIELDS.indexOf(field) === -1;
    });
    if (notEditable.length > 0) {
      return {
        ok: false,
        error: "Not a device field that can be changed: " + notEditable.join(", ") + ".",
      };
    }

    // Step 3: tidy and check the new values.
    const record = {};
    const tidyProblem = copyDeviceValues_(changes, fields, record);
    if (tidyProblem) return { ok: false, error: tidyProblem };
    const emptied = DEVICE_REQUIRED_FIELDS.filter(function (field) {
      return record[field] === "";
    });
    if (emptied.length > 0) {
      return { ok: false, error: "These fields cannot be left empty: " + emptied.join(", ") + "." };
    }
    const valueProblem = checkExactChoices_(record, DEVICE_CHOICES) || checkDeviceDates_(record);
    if (valueProblem) return { ok: false, error: valueProblem };

    // Step 4: find the device's row.
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const sheet = getTab_(spreadsheet, CONFIG.DEVICES_TAB);
    const headers = getHeaders_(sheet);
    const rowNumber = findRowNumber_(sheet, headers, "device_id", id);
    if (!rowNumber) {
      return {
        ok: false,
        code: "not_found",
        error: "No device with device_id " + id + " was found on the Devices tab.",
      };
    }
    const timeZone = spreadsheet.getSpreadsheetTimeZone();
    const before = rowForPage_(
      rowValuesAsObject_(sheet, headers, rowNumber),
      DEVICE_DATE_COLUMNS,
      timeZone
    );

    // Step 5: keep only the fields whose value really changes.
    const changed = fields.filter(function (field) {
      return String(before[field]) !== String(record[field]);
    });
    if (changed.length === 0) return { ok: true, changed_fields: [], device: before };

    // Step 6: write the changed cells and who changed them, then save.
    const now = new Date().toISOString();
    const userEmail = actorEmail || Session.getEffectiveUser().getEmail();
    record.last_updated_by = normaliseEmail_(userEmail);
    record.last_updated_at = now;
    const toWrite = changed.concat(["last_updated_by", "last_updated_at"]);
    toWrite.forEach(function (field) {
      sheet
        .getRange(rowNumber, headers.indexOf(field) + 1, 1, 1)
        .setValues([[toCellValue_(record[field], timeZone)]]);
    });
    try {
      SpreadsheetApp.flush();
    } catch (err) {
      return {
        ok: false,
        error:
          "Nothing was changed, because Google Sheets refused the update: " +
          (err && err.message ? err.message : err),
      };
    }

    // Step 7: the audit row names the device and the fields, never values.
    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: now,
      user_email: userEmail,
      action: "update_device",
      patient_id: cleanText_(before.patient_id),
      tab_affected: CONFIG.DEVICES_TAB,
      details:
        "updateDevice (" +
        CONFIG.TENANT_NAME +
        "): device " +
        id +
        " changed " +
        changed.join(", "),
    });

    // Step 8: date cells show as dd/mm/yyyy, last_updated_at as a timestamp.
    const formatNote = formatWrittenCells_(
      sheet,
      headers,
      rowNumber,
      toWrite,
      DEVICE_DATE_COLUMNS,
      typedColumnsOnTab_(spreadsheet, sheet)
    );
    const answer = {
      ok: true,
      changed_fields: changed,
      device: rowForPage_(
        rowValuesAsObject_(sheet, headers, rowNumber),
        DEVICE_DATE_COLUMNS,
        timeZone
      ),
    };
    if (formatNote) answer.format_note = formatNote;
    return answer;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Every device on the Devices tab for one patient, newest fitted_date first
 * (the same fitted_date: the one recorded last first), as the page shows
 * them. Dates come back as YYYY-MM-DD text, like getPatient's.
 *
 * It only reads. getPatient calls it, and getPatient's view_patient row in
 * the Audit Log covers this read too. When the Devices tab does not exist
 * yet (before setupDevicesTab has been run), the list is empty and
 * devices_tab_missing is true, so the patient page still opens.
 *
 * @param {string} patientId  The patient whose devices to read.
 * @return {Object} { ok: true, devices, devices_tab_missing } or { ok: false, error }.
 */
function getDevicesForPatient(patientId) {
  try {
    const id = cleanText_(patientId);
    if (!id) return { ok: false, error: "patient_id is required." };
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const sheet = spreadsheet.getSheetByName(CONFIG.DEVICES_TAB);
    if (!sheet) return { ok: true, devices: [], devices_tab_missing: true };
    const timeZone = spreadsheet.getSpreadsheetTimeZone();
    const devices = getRowsAsObjects_(sheet)
      .filter(function (d) {
        return cleanText_(d.patient_id) === id;
      })
      .map(function (d) {
        return rowForPage_(d, DEVICE_DATE_COLUMNS, timeZone);
      });
    // "YYYY-MM-DD" and UTC timestamps sort in date order as text.
    devices.sort(function (a, b) {
      const keys = ["fitted_date", "created_at"];
      for (let i = 0; i < keys.length; i++) {
        const x = String(a[keys[i]] || "");
        const y = String(b[keys[i]] || "");
        if (x !== y) return x < y ? 1 : -1;
      }
      return 0;
    });
    return { ok: true, devices: devices, devices_tab_missing: false };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Copies the named fields from what the caller sent into record, tidied:
 * text is trimmed, empty values become "". Anything that is not text or a
 * number is refused. Returns "" or a message.
 */
function copyDeviceValues_(source, fields, record) {
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i];
    const value = source[field];
    if (value !== null && value !== undefined && typeof value === "object") {
      return field + " must be text.";
    }
    record[field] = isBlank_(value) ? "" : String(value).trim();
  }
  return "";
}

/** The Devices date fields that are filled in must be real dates written as YYYY-MM-DD. */
function checkDeviceDates_(record) {
  const dates = DEVICE_DATE_COLUMNS.dates;
  for (let i = 0; i < dates.length; i++) {
    const field = dates[i];
    if (isBlank_(record[field])) continue;
    if (!parseIsoDay_(cleanText_(record[field]))) {
      return field + " must be a date written as YYYY-MM-DD, for example 2026-12-18.";
    }
  }
  return "";
}

/**
 * The emails of everyone with active "yes" on the Staff tab, lower case,
 * plus the owner (who is always let in, see CONFIG.OWNER_EMAIL). These are
 * the people who can be named as fitted_by.
 */
function activeStaffEmails_(spreadsheet) {
  const staffSheet = spreadsheet.getSheetByName(CONFIG.STAFF_TAB);
  const members = staffSheet ? getRowsAsObjects_(staffSheet) : [];
  const emails = members
    .filter(function (m) {
      return cleanText_(m.active).toLowerCase() === "yes" && !isBlank_(m.email);
    })
    .map(function (m) {
      return normaliseEmail_(m.email);
    });
  const owner = normaliseEmail_(CONFIG.OWNER_EMAIL);
  if (emails.indexOf(owner) === -1) emails.push(owner);
  return emails;
}

// ---------------------------------------------------------------------------
// 4. Dashboard numbers
// ---------------------------------------------------------------------------
/**
 * Reads the Patients and Followups tabs and works out everything the
 * dashboard screen shows (spec section 3).
 *
 * One planned contact can have several rows on the Followups tab: the row
 * that scheduled it, then one row per call made about it (the dashboard's
 * "Called" and "Attempted" buttons each add a row through addFollowup).
 * Rows with the same patient_id, followup_type and scheduled_date are the
 * same planned contact. It is "open" until one of its rows has
 * contact_successful "yes" (blank, "no" and "partial" all leave it open), and
 * each open planned contact is counted once.
 *
 * The queues, by how many days late an open planned contact is:
 *   due soon       0 to 7 days ahead (due today counts here)
 *   recently due   1 to 7 days late
 *   overdue        more than 7 days late, with critical (more than 21)
 *                  as part of it; these are the rows of the overdue table
 *
 * Only ACTIVE patients' follow-ups go into due soon, recently due, overdue,
 * critical and the lists. A patient marked inactive, deceased or
 * lost_to_follow_up never appears there, so nobody is asked to phone them or
 * their family. The success rate counts every call made (each row with a
 * contact_attempted_date), for any patient.
 *
 * all_active_patients lists every active patient, A to Z by name, whether or
 * not they have a follow-up due. It is what the "Total active patients" tile
 * opens, so a clinician can find anyone from the dashboard. It has no cap:
 * a clinic with 500 active patients gets 500 rows. Each row carries only
 * what that list shows (id, name, phone, practitioner), nothing clinical.
 *
 * @return {Object} { ok: true, total_active_patients, due_soon, recently_due,
 *   overdue_count, critical_count, contact_success_rate_30d,
 *   contact_attempts_30d, contact_successes_30d, overdue_patients,
 *   due_soon_patients, recently_due_patients, critical_patients,
 *   all_active_patients, generated_at } or { ok: false, error: "..." }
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
 * Writes one "view_dashboard" row to the Audit Log for a dashboard load by a
 * signed-in staff member. The V1 spec (section 2, Tab 3) asks for every read
 * of patient data to be logged, and the dashboard answer carries the name
 * and phone of every active patient (all_active_patients).
 *
 * doPost calls this on every getDashboard request: the first load, a reload,
 * and the quiet refresh the page does after a call is saved. The page could
 * ask to skip the log for that refresh, but then anyone with a valid sign-in
 * could fetch the whole patient list without leaving a trace, so the server
 * logs every request it answers.
 *
 * Like view_patient, only the fact of the read is logged (who, when, how
 * many patients), never the names or numbers shown. patient_id is blank
 * because one load covers many patients.
 *
 * testGetDashboardData in the editor does not come through here, so running
 * it writes nothing.
 *
 * @param {string} actorEmail  The signed-in staff member's email.
 * @param {Object} data        getDashboardData()'s answer, for the counts.
 */
function recordDashboardView_(actorEmail, data) {
  const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
    timestamp: new Date().toISOString(),
    user_email: actorEmail,
    action: "view_dashboard",
    patient_id: "",
    tab_affected: CONFIG.PATIENTS_TAB + ", " + CONFIG.FOLLOWUPS_TAB,
    details:
      "getDashboard (" +
      CONFIG.TENANT_NAME +
      "): loaded the dashboard with " +
      plural_(data.all_active_patients.length, "active patient") +
      " listed",
  });
}

/**
 * Does the counting. It gets plain lists of row objects and a "today" day
 * number, and touches no Google service, so the offline Node tests can run it
 * with made-up rows and any date they like.
 */
function buildDashboard_(patients, followups, today, sheetTimeZone) {
  // Look up patients by id, so each list row can show the name and phone.
  const patientsById = {};
  patients.forEach(function (p) {
    const id = cleanText_(p.patient_id);
    if (id) patientsById[id] = p;
  });

  const allActiveRows = patients.filter(isActive_).map(function (p) {
    return {
      patient_id: cleanText_(p.patient_id),
      full_name: cleanText_(p.full_name),
      primary_phone: cleanText_(p.primary_phone),
      assigned_practitioner: cleanText_(p.assigned_practitioner),
    };
  });
  sortByName_(allActiveRows);
  let attempts30d = 0;
  let successes30d = 0;

  // Step 1: go through every row once. Count calls for the success rate, and
  // gather rows into planned contacts (see the note above getDashboardData).
  const planned = {}; // key -> { row, patient, scheduled, closed }
  const plannedOrder = [];
  followups.forEach(function (f) {
    const successful = cleanText_(f.contact_successful).toLowerCase() === "yes";

    // Success rate: every call made in the last 30 days (today and 30 days
    // ago both count), open or not.
    const attempted = toDayNumber_(f.contact_attempted_date, sheetTimeZone);
    if (attempted !== null) {
      const daysAgo = today - attempted;
      if (daysAgo >= 0 && daysAgo <= DASHBOARD.SUCCESS_RATE_WINDOW_DAYS) {
        attempts30d++;
        if (successful) successes30d++;
      }
    }

    // The queues only look at follow-ups with a scheduled date, for patients
    // who are active. A follow-up whose patient_id matches no patient is left
    // out too, because we can't tell if they are active.
    const patientId = cleanText_(f.patient_id);
    const patient = patientsById[patientId];
    if (!patient || !isActive_(patient)) return;
    const scheduled = toDayNumber_(f.scheduled_date, sheetTimeZone);
    if (scheduled === null) return;

    const key = plannedContactKey_(f, scheduled);
    if (!planned[key]) {
      planned[key] = { row: f, patient: patient, scheduled: scheduled, closed: false };
      plannedOrder.push(key);
    }
    if (successful) planned[key].closed = true;
  });

  // Step 2: put each open planned contact into its queue.
  const dueSoonRows = [];
  const recentlyDueRows = [];
  const overdueRows = [];
  plannedOrder.forEach(function (key) {
    const item = planned[key];
    if (item.closed) return;
    const daysLate = today - item.scheduled; // negative means still in the future
    const base = {
      patient_id: cleanText_(item.row.patient_id),
      full_name: cleanText_(item.patient.full_name),
      primary_phone: cleanText_(item.patient.primary_phone),
      assigned_practitioner: cleanText_(item.patient.assigned_practitioner),
      followup_type: cleanText_(item.row.followup_type),
      scheduled_date: dayNumberToText_(item.scheduled),
    };

    if (daysLate <= 0 && -daysLate <= DASHBOARD.DUE_SOON_DAYS) {
      dueSoonRows.push(Object.assign(base, { days_until: -daysLate }));
    } else if (daysLate >= 1 && daysLate <= DASHBOARD.RECENTLY_DUE_LOOKBACK_DAYS) {
      recentlyDueRows.push(Object.assign(base, { days_late: daysLate }));
    }
    if (daysLate > DASHBOARD.OVERDUE_AFTER_DAYS) {
      const critical = daysLate > DASHBOARD.CRITICAL_AFTER_DAYS;
      overdueRows.push(
        Object.assign(base, { days_overdue: daysLate, tier: critical ? "critical" : "overdue" })
      );
    }
  });

  // Step 3: sort. Same number of days: sort by name so the order doesn't
  // jump around between page loads.
  sortRows_(dueSoonRows, "days_until", true); // soonest first
  sortRows_(recentlyDueRows, "days_late", false); // latest first
  sortRows_(overdueRows, "days_overdue", false); // most overdue first
  const criticalRows = overdueRows.filter(function (row) {
    return row.tier === "critical";
  });

  const cap = DASHBOARD.MAX_OVERDUE_ROWS;
  return {
    ok: true,
    total_active_patients: allActiveRows.length,
    due_soon: dueSoonRows.length,
    recently_due: recentlyDueRows.length,
    overdue_count: overdueRows.length, // critical follow-ups are counted here too
    critical_count: criticalRows.length,
    contact_success_rate_30d:
      attempts30d === 0 ? null : Math.round((successes30d / attempts30d) * 100),
    contact_attempts_30d: attempts30d,
    contact_successes_30d: successes30d,
    overdue_patients: overdueRows.slice(0, cap),
    due_soon_patients: dueSoonRows.slice(0, cap),
    recently_due_patients: recentlyDueRows.slice(0, cap),
    critical_patients: criticalRows.slice(0, cap),
    all_active_patients: allActiveRows, // no cap: every active patient
    generated_at: null, // getDashboardData() fills this in
  };
}

/**
 * Sorts list rows A to Z by full_name, ignoring capitals, so "van Wyk" sits
 * among the Vs and not after every capitalised name. Two patients with the
 * same name are put in patient_id order, so the list doesn't swap them
 * around between page loads.
 */
function sortByName_(rows) {
  rows.sort(function (a, b) {
    const nameA = a.full_name.toLowerCase();
    const nameB = b.full_name.toLowerCase();
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    return a.patient_id < b.patient_id ? -1 : a.patient_id > b.patient_id ? 1 : 0;
  });
}

/** Sorts list rows by a day count (smallest first if ascending), then by name. */
function sortRows_(rows, field, ascending) {
  rows.sort(function (a, b) {
    if (a[field] !== b[field]) return ascending ? a[field] - b[field] : b[field] - a[field];
    return a.full_name < b.full_name ? -1 : a.full_name > b.full_name ? 1 : 0;
  });
}

// ---------------------------------------------------------------------------
// 4a. Daily follow-up scheduling
// ---------------------------------------------------------------------------
// Every active patient with a fitting_date gets five follow-ups on the
// Followups tab (STANDARD_FOLLOWUPS: 14, 42, 90, 180 and 365 days after
// fitting). scheduleFollowups() adds whichever of the five a patient does not
// have yet. A daily trigger runs it at 06:00 (installDailyScheduleTrigger),
// so a new patient's follow-ups reach the dashboard by the next morning
// without anyone typing them in.
//
// "Does not have yet" means: no row on the Followups tab with that patient_id
// and that followup_type, whatever the row's date or result. So running it a
// second time adds nothing, rows typed in by hand are respected, and a
// patient whose week_2 was logged as a call already has their week_2.
//
// A missing follow-up whose date is more than 30 days before today
// (SCHEDULE.LEAVE_OUT_PAST_DUE_AFTER_DAYS) is left out and never added, on
// the first run and every run after. The Audit Log line counts them.

/**
 * Adds the missing standard follow-ups for every active patient, then writes
 * one summary row to the Audit Log. Safe to run as often as you like: rows
 * that exist are never added again.
 *
 * Runs from the daily trigger, or by pressing Run in the editor (do that once
 * after installing, to add the follow-ups for patients who are already on the
 * Patients tab). Patients are skipped when their status is not "active", or
 * their fitting_date is blank or not a date. A follow-up more than 30 days
 * past its date is left out.
 *
 * A failure (a missing tab, the Sheets service off) is thrown, not returned:
 * when the daily trigger fails, Google then emails the script's owner.
 *
 * @return {Object} { ok: true, created, patients_scheduled, patients_skipped,
 *   skipped_reasons, left_out_past_due, details }, or { ok: false, error } when another run was
 *   still busy and this one gave up without writing anything.
 */
function scheduleFollowups() {
  // A script lock lets one run at a time through. Without it, the trigger
  // and a press of Run at the same moment could both see "week_2 missing"
  // and both add it.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(SCHEDULE.LOCK_WAIT_MS)) {
    const busy = "Another scheduling run is still going. Nothing was added; try again shortly.";
    Logger.log(busy);
    return { ok: false, error: busy };
  }
  try {
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const followupsSheet = getTab_(spreadsheet, CONFIG.FOLLOWUPS_TAB);
    const plan = planStandardFollowups_(
      getRowsAsObjects_(getTab_(spreadsheet, CONFIG.PATIENTS_TAB)),
      getRowsAsObjects_(followupsSheet),
      spreadsheet.getSpreadsheetTimeZone(),
      // Today's date in Johannesburg, as for the dashboard.
      toDayNumber_(new Date(), Session.getScriptTimeZone())
    );

    const records = plan.rows.map(function (row) {
      return {
        followup_id: Utilities.getUuid(),
        patient_id: row.patient_id,
        scheduled_date: row.scheduled_date,
        followup_type: row.followup_type,
      };
    });
    let formatNote = "";
    if (records.length > 0) {
      formatNote = appendRowsKeepingTable_(spreadsheet, followupsSheet, records, "followup_id");
    }

    const details = describeScheduleRun_(plan, records.length);
    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: new Date().toISOString(),
      user_email: Session.getEffectiveUser().getEmail(),
      action: "schedule_run",
      patient_id: "",
      tab_affected: CONFIG.FOLLOWUPS_TAB,
      details: details,
    });
    Logger.log(details);

    const result = {
      ok: true,
      created: records.length,
      patients_scheduled: plan.patients_scheduled,
      patients_skipped: plan.patients_skipped,
      skipped_reasons: plan.skipped_reasons,
      left_out_past_due: plan.left_out_past_due,
      details: details,
    };
    if (formatNote) result.format_note = formatNote;
    return result;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Works out which follow-ups scheduleFollowups() should add. It gets plain
 * lists of row objects and touches no Google service, so the offline tests
 * can run it with made-up rows.
 *
 * @return {Object} {
 *   rows: [{ patient_id, followup_type, scheduled_date: "YYYY-MM-DD" }],
 *   patients_scheduled: how many patients got at least one new row,
 *   patients_skipped: how many patients were left out,
 *   skipped_reasons: { "inactive": 2, "missing fitting_date": 1, ... },
 *   left_out_past_due: how many missing follow-ups were left out because
 *     their date is more than 30 days before today }
 *   An active patient who already has all five, or whose missing ones are
 *   all left out, is neither scheduled nor skipped.
 *
 * @param {number} today today's day number (see toDayNumber_)
 */
function planStandardFollowups_(patients, followups, timeZone, today) {
  const oldestDayToAdd = today - SCHEDULE.LEAVE_OUT_PAST_DUE_AFTER_DAYS;
  // Every patient_id + followup_type pair already on the Followups tab.
  const existing = {};
  followups.forEach(function (f) {
    existing[followupKey_(f.patient_id, f.followup_type)] = true;
  });

  const rows = [];
  const skippedReasons = {};
  let patientsScheduled = 0;
  let patientsSkipped = 0;
  let leftOutPastDue = 0;
  patients.forEach(function (patient) {
    const patientId = cleanText_(patient.patient_id);
    const skipReason = scheduleSkipReason_(patient, patientId, timeZone);
    if (skipReason) {
      patientsSkipped++;
      skippedReasons[skipReason] = (skippedReasons[skipReason] || 0) + 1;
      return;
    }

    const fitted = readFittingDay_(patient.fitting_date, timeZone);
    let added = 0;
    STANDARD_FOLLOWUPS.forEach(function (standard) {
      const key = followupKey_(patientId, standard.type);
      if (existing[key]) return;
      existing[key] = true; // a patient listed twice still gets one of each
      const scheduledDay = fitted + standard.days_after_fitting;
      if (scheduledDay < oldestDayToAdd) {
        leftOutPastDue++;
        return;
      }
      rows.push({
        patient_id: patientId,
        followup_type: standard.type,
        scheduled_date: dayNumberToText_(scheduledDay),
      });
      added++;
    });
    if (added > 0) patientsScheduled++;
  });

  return {
    rows: rows,
    patients_scheduled: patientsScheduled,
    patients_skipped: patientsSkipped,
    skipped_reasons: skippedReasons,
    left_out_past_due: leftOutPastDue,
  };
}

/**
 * Why a patient gets no follow-ups, in a few words for the Audit Log, or ""
 * when they should get them.
 */
function scheduleSkipReason_(patient, patientId, timeZone) {
  if (!patientId) return "missing patient_id";
  const status = cleanText_(patient.status).toLowerCase();
  if (status === "") return "no status";
  if (status !== "active") {
    return PATIENT_CHOICES.status.indexOf(status) !== -1 ? status : "unknown status";
  }
  if (isBlank_(patient.fitting_date)) return "missing fitting_date";
  if (readFittingDay_(patient.fitting_date, timeZone) === null) return "unreadable fitting_date";
  return "";
}

/**
 * A fitting_date cell as a day number (see toDayNumber_), or null. Only a
 * real date cell or text written as YYYY-MM-DD is accepted. toDayNumber_
 * would also guess at other text, and "01/11/2026" read the American way is
 * 11 January, ten months out: better to skip the patient and say so.
 */
function readFittingDay_(value, timeZone) {
  if (isDate_(value)) return toDayNumber_(value, timeZone);
  const text = cleanText_(value);
  return parseIsoDay_(text) ? toDayNumber_(text, timeZone) : null;
}

/** "patient_id|followup_type", the pair that makes a follow-up unique here. */
function followupKey_(patientId, followupType) {
  return cleanText_(patientId) + "|" + cleanText_(followupType).toLowerCase();
}

/**
 * The Audit Log line for one run, for example
 * "scheduleFollowups (Demo Clinic): scheduled 12 new follow-ups for 4
 * patients, skipped 2 patients (1 deceased, 1 missing fitting_date), left out
 * 3 follow-ups more than 30 days past due". The last part only appears when
 * something was left out.
 */
function describeScheduleRun_(plan, created) {
  const reasons = Object.keys(plan.skipped_reasons)
    .sort()
    .map(function (reason) {
      return plan.skipped_reasons[reason] + " " + reason;
    });
  return (
    "scheduleFollowups (" +
    CONFIG.TENANT_NAME +
    "): scheduled " +
    plural_(created, "new follow-up") +
    " for " +
    plural_(plan.patients_scheduled, "patient") +
    ", skipped " +
    plural_(plan.patients_skipped, "patient") +
    (reasons.length > 0 ? " (" + reasons.join(", ") + ")" : "") +
    (plan.left_out_past_due > 0
      ? ", left out " +
        plural_(plan.left_out_past_due, "follow-up") +
        " more than " +
        SCHEDULE.LEAVE_OUT_PAST_DUE_AFTER_DAYS +
        " days past due"
      : "")
  );
}

/**
 * Editor button. Makes scheduleFollowups run every day between 06:00 and
 * 07:00 Johannesburg time (Google picks the minute). Any earlier daily
 * trigger for it is removed first, so pressing this twice still leaves one.
 *
 * The first time, Google asks for a new permission ("Allow this application
 * to run when you are not present"), because the trigger runs on its own.
 *
 * @return {Object} { ok: true, removed, message }
 */
function installDailyScheduleTrigger() {
  const removed = removeScheduleTriggers_();
  const timeZone = Session.getScriptTimeZone();
  ScriptApp.newTrigger(SCHEDULE.FUNCTION_NAME)
    .timeBased()
    .everyDays(1)
    .atHour(SCHEDULE.HOUR)
    .inTimezone(timeZone)
    .create();
  const message =
    "Installed: " +
    SCHEDULE.FUNCTION_NAME +
    " runs every day between " +
    SCHEDULE.HOUR +
    ":00 and " +
    (SCHEDULE.HOUR + 1) +
    ":00 (" +
    timeZone +
    ")." +
    (removed > 0 ? " Replaced " + plural_(removed, "older trigger") + "." : "");
  Logger.log(message);
  return { ok: true, removed: removed, message: message };
}

/**
 * Editor button. Stops the daily run by deleting its trigger. Patients and
 * follow-ups are not touched.
 *
 * @return {Object} { ok: true, removed, message }
 */
function removeDailyScheduleTrigger() {
  const removed = removeScheduleTriggers_();
  const message =
    removed > 0
      ? "Removed the daily " + SCHEDULE.FUNCTION_NAME + " trigger."
      : "There was no daily " + SCHEDULE.FUNCTION_NAME + " trigger to remove.";
  Logger.log(message);
  return { ok: true, removed: removed, message: message };
}

/** Deletes every time-based trigger that runs scheduleFollowups; returns how many. */
function removeScheduleTriggers_() {
  let removed = 0;
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (
      trigger.getHandlerFunction() === SCHEDULE.FUNCTION_NAME &&
      trigger.getEventType() === ScriptApp.EventType.CLOCK
    ) {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  });
  return removed;
}

// ---------------------------------------------------------------------------
// 4b. Insights page numbers (Session 14)
// ---------------------------------------------------------------------------
// The Insights page (insights.html) is for the clinic coordinator, not for
// funders. Every chart on it answers one of five questions:
//
//   1. Who are our patients?                 amputation levels and causes
//   2. What devices are in the field now?    devices in use by type, all by status
//   3. Why are devices leaving service?      the status_reason of each one
//   4. Are we reaching people early enough?  contact success rate, week by week
//   5. Is the overdue backlog shrinking?     overdue and critical counts, and
//                                            follow-ups scheduled against done
//
// getInsightsData() works out every number here, on the server, and sends
// back counts only: never a name or a phone number. That is why its Audit
// Log row can be written before the answer goes back without listing anyone.
//
// Pressing a bar on the page asks getInsightsDrilldown() for the people
// behind that one number. That answer does hold names and phone numbers, so
// it has its own Audit Log row (view_insights_drilldown), written before the
// list is sent, the same "no log, no data" rule as the dashboard.
//
// Both use buildInsights_(), so the list a bar opens always has the same
// people in it as the bar counts.
//
// Weeks run Monday to Sunday. The first and last week of a range can be
// shorter than seven days when the range starts or ends mid-week; each
// week's week_start is the first day of it that falls inside the range.

// The date ranges the page offers, and how many days each covers, today
// included. "All time" starts at the earliest date in the Sheet.
const INSIGHTS = {
  DEFAULT_PRESET: "last_90_days",
  CUSTOM_PRESET: "custom",
  ALL_TIME_PRESET: "all_time",
  PRESETS: {
    last_30_days: { label: "Last 30 days", days: 30 },
    last_90_days: { label: "Last 90 days", days: 90 },
    last_12_months: { label: "Last 12 months", days: 365 },
    all_time: { label: "All time", days: null },
  },
  // The only keys getInsightsData accepts in options. Anything else is refused.
  OPTION_KEYS: ["preset", "start_date", "end_date"],
  // The only keys getInsightsDrilldown accepts in segment.
  SEGMENT_KEYS: ["chart", "key", "series"],
  // The longest range, in days (ten years). It keeps a typing slip such as
  // 1026 instead of 2026 from asking for a thousand years of weeks.
  MAX_RANGE_DAYS: 3653,
  // Devices a patient is using now ("in the field").
  IN_FIELD_STATUSES: ["Active", "Replacement needed"],
  // Devices that have left service, or are about to, and so have a reason.
  LEFT_SERVICE_STATUSES: [
    "Abandoned",
    "Recovered for recycling",
    "Decommissioned",
    "Replacement needed",
  ],
};

// Every chart a bar can be pressed on, with the words the Audit Log uses
// for it. series lists the lines or bar groups of a chart that has more
// than one; a drill-down on those charts must name one.
const INSIGHTS_CHARTS = {
  amputation_level: { title: "Patients by amputation level", series: [] },
  amputation_cause: { title: "Patients by amputation cause", series: [] },
  not_recorded: { title: "Patients with details not recorded", series: [] },
  device_type: { title: "Devices in the field by type", series: [] },
  device_status: { title: "All devices by status", series: [] },
  abandonment_reason: { title: "Why devices left service", series: [] },
  contact_success: { title: "Contact success rate", series: [] },
  overdue: { title: "Overdue and critical follow-ups", series: ["overdue", "critical"] },
  followup_volume: { title: "Follow-up volume", series: ["scheduled", "completed"] },
};

// The three details the data quality line counts as missing.
const INSIGHTS_NOT_RECORDED_KEYS = ["level", "cause", "side"];

/**
 * Works out every number on the Insights page for one date range, writes a
 * view_insights row to the Audit Log, then returns the numbers.
 *
 * What the date range changes:
 *  - why devices left service: only devices whose status_change_date is in
 *    the range ("All time" also counts devices with no status_change_date)
 *  - the three weekly charts: one point per week of the range
 * Patient mix and the two device inventory charts describe the clinic as it
 * is today, so the range does not change them. Patient mix counts active
 * patients only, the same people as the dashboard's "Total active patients".
 *
 * @param {Object} options  { preset, start_date, end_date }, all optional.
 *   preset is "last_30_days", "last_90_days" (the default),
 *   "last_12_months", "all_time" or "custom". start_date and end_date are
 *   "YYYY-MM-DD" and go with "custom" (sending them alone also means custom).
 * @param {string} actorEmail  The signed-in staff member's email. Left out
 *   when run from the editor, where the owner's email is used instead.
 * @return {Object} { ok: true, date_range, patient_mix, device_inventory,
 *   operational_health, rows_aggregated, devices_tab_missing, generated_at }
 *   or { ok: false, error }.
 */
function getInsightsData(options, actorEmail) {
  try {
    const optionProblem = checkInsightsKeys_(options, INSIGHTS.OPTION_KEYS, "options");
    if (optionProblem) return { ok: false, code: "bad_request", error: optionProblem };

    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const data = readInsightsTabs_(spreadsheet);
    const now = new Date();
    const today = toDayNumber_(now, Session.getScriptTimeZone());
    const range = resolveInsightsRange_(options, today, earliestInsightsDay_(data));
    if (range.error) return { ok: false, code: "bad_request", error: range.error };

    const built = buildInsights_(data, range, today);
    const result = summariseInsights_(built, range, data);
    result.generated_at = now.toISOString();

    // Logged before the numbers go back: if the Audit Log can't be
    // written, this throws and the catch below answers with an error.
    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: now.toISOString(),
      user_email: actorEmail || Session.getEffectiveUser().getEmail(),
      action: "view_insights",
      patient_id: "",
      tab_affected: insightsTabsRead_(data),
      details:
        "getInsights (" +
        CONFIG.TENANT_NAME +
        "): " +
        describeInsightsRange_(range) +
        "; counted " +
        plural_(data.patients.length, "patient row") +
        ", " +
        plural_(data.followups.length, "follow-up row") +
        " and " +
        plural_(data.devices.length, "device row") +
        "; counts only, no names",
    });
    return result;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Lists the patients (or devices, or calls) behind one number on the
 * Insights page: the bar, line point or data quality count that was
 * pressed. Writes a view_insights_drilldown row to the Audit Log first.
 *
 * @param {Object} options  The same date range options as getInsightsData,
 *   so the list matches the chart on screen.
 * @param {Object} segment  { chart, key, series }. chart is one of
 *   INSIGHTS_CHARTS. key is the bar's label as getInsightsData sent it (a
 *   level, a cause, a device type, a status, a reason, "level", "cause" or
 *   "side" for not_recorded, or a week_start for the weekly charts).
 *   series is needed for the overdue chart ("overdue" or "critical") and
 *   the follow-up volume chart ("scheduled" or "completed").
 * @param {string} actorEmail  The signed-in staff member's email.
 * @return {Object} { ok: true, chart, key, series, title, kind, rows,
 *   date_range } or { ok: false, error }. kind is "patients", "devices",
 *   "calls" or "followups", and says which details each row carries.
 */
function getInsightsDrilldown(options, segment, actorEmail) {
  try {
    const optionProblem = checkInsightsKeys_(options, INSIGHTS.OPTION_KEYS, "options");
    if (optionProblem) return { ok: false, code: "bad_request", error: optionProblem };
    const segmentProblem = checkInsightsSegment_(segment);
    if (segmentProblem) return { ok: false, code: "bad_request", error: segmentProblem };

    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const data = readInsightsTabs_(spreadsheet);
    const now = new Date();
    const today = toDayNumber_(now, Session.getScriptTimeZone());
    const range = resolveInsightsRange_(options, today, earliestInsightsDay_(data));
    if (range.error) return { ok: false, code: "bad_request", error: range.error };

    const built = buildInsights_(data, range, today);
    const chart = cleanText_(segment.chart);
    const key = cleanText_(segment.key);
    const series = cleanText_(segment.series);
    const found = findInsightsSegment_(built, chart, key, series);
    const rows = insightsDrilldownRows_(found.kind, found.members, data);
    const title = INSIGHTS_CHARTS[chart].title + ": " + (series ? series + ", " : "") + key;

    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: now.toISOString(),
      user_email: actorEmail || Session.getEffectiveUser().getEmail(),
      action: "view_insights_drilldown",
      patient_id: "",
      tab_affected: insightsTabsRead_(data),
      details:
        "getInsightsDrilldown (" +
        CONFIG.TENANT_NAME +
        "): " +
        title +
        ", " +
        describeInsightsRange_(range) +
        "; listed " +
        plural_(rows.length, "row"),
    });
    return {
      ok: true,
      chart: chart,
      key: key,
      series: series,
      title: title,
      kind: found.kind,
      rows: rows,
      date_range: insightsRangeForPage_(range),
    };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Refuses anything that is not a plain object of allowed keys. Missing
 * (undefined or null) counts as an empty object. Returns "" or a message.
 */
function checkInsightsKeys_(value, allowed, name) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "object" || Array.isArray(value)) {
    return name + " must be an object, for example {}.";
  }
  const unknown = Object.keys(value).filter(function (key) {
    return allowed.indexOf(key) === -1;
  });
  if (unknown.length > 0) {
    return (
      "Unknown key in " +
      name +
      ": " +
      unknown.join(", ") +
      ". Use only: " +
      allowed.join(", ") +
      "."
    );
  }
  return "";
}

/** Checks a drill-down segment. Returns "" or a message. */
function checkInsightsSegment_(segment) {
  if (segment === undefined || segment === null) return "segment is required.";
  const keyProblem = checkInsightsKeys_(segment, INSIGHTS.SEGMENT_KEYS, "segment");
  if (keyProblem) return keyProblem;
  const chart = cleanText_(segment.chart);
  if (!Object.prototype.hasOwnProperty.call(INSIGHTS_CHARTS, chart)) {
    return "Unknown chart. Use one of: " + Object.keys(INSIGHTS_CHARTS).join(", ") + ".";
  }
  if (isBlank_(segment.key)) return "segment.key is required.";
  const allowedSeries = INSIGHTS_CHARTS[chart].series;
  const series = cleanText_(segment.series);
  if (allowedSeries.length === 0 && series) {
    return "The " + chart + " chart has no series. Leave segment.series out.";
  }
  if (allowedSeries.length > 0 && allowedSeries.indexOf(series) === -1) {
    return "The " + chart + " chart needs segment.series: " + allowedSeries.join(" or ") + ".";
  }
  if (
    chart === "not_recorded" &&
    INSIGHTS_NOT_RECORDED_KEYS.indexOf(cleanText_(segment.key)) === -1
  ) {
    return (
      "For not_recorded, segment.key is one of: " + INSIGHTS_NOT_RECORDED_KEYS.join(", ") + "."
    );
  }
  return "";
}

/**
 * Reads the three tabs the Insights page counts. The Devices tab is
 * optional (before setupDevicesTab has been run there is none): its charts
 * are then empty and devices_tab_missing is true.
 */
function readInsightsTabs_(spreadsheet) {
  const devicesSheet = spreadsheet.getSheetByName(CONFIG.DEVICES_TAB);
  return {
    patients: getRowsAsObjects_(getTab_(spreadsheet, CONFIG.PATIENTS_TAB)),
    followups: getRowsAsObjects_(getTab_(spreadsheet, CONFIG.FOLLOWUPS_TAB)),
    devices: devicesSheet ? getRowsAsObjects_(devicesSheet) : [],
    devicesTabMissing: !devicesSheet,
    // Date cells come back as midnight in the SPREADSHEET's time zone, so
    // they are read in that zone (see getDashboardData).
    timeZone: spreadsheet.getSpreadsheetTimeZone(),
  };
}

/** The tab_affected text for the Audit Log: the tabs that were read. */
function insightsTabsRead_(data) {
  const tabs = [CONFIG.PATIENTS_TAB, CONFIG.FOLLOWUPS_TAB];
  if (!data.devicesTabMissing) tabs.push(CONFIG.DEVICES_TAB);
  return tabs.join(", ");
}

/**
 * The earliest day anything happened in the Sheet: a patient added or
 * fitted, a follow-up scheduled or a call made, a device fitted or its
 * status changed. "All time" starts here. null when the tabs are empty.
 */
function earliestInsightsDay_(data) {
  let earliest = null;
  const consider = function (value) {
    const day = toDayNumber_(value, data.timeZone);
    if (day !== null && (earliest === null || day < earliest)) earliest = day;
  };
  data.patients.forEach(function (p) {
    consider(p.created_at);
    consider(p.fitting_date);
  });
  data.followups.forEach(function (f) {
    consider(f.scheduled_date);
    consider(f.contact_attempted_date);
  });
  data.devices.forEach(function (d) {
    consider(d.fitted_date);
    consider(d.status_change_date);
  });
  return earliest;
}

/**
 * Turns the page's options into a range of day numbers (see toDayNumber_),
 * both ends included: { preset, start, end, label }, or { error }.
 * Options must already have passed checkInsightsKeys_.
 */
function resolveInsightsRange_(options, today, earliestDay) {
  const opts = options || {};
  const hasDates = !isBlank_(opts.start_date) || !isBlank_(opts.end_date);
  let preset = cleanText_(opts.preset);
  if (!preset) preset = hasDates ? INSIGHTS.CUSTOM_PRESET : INSIGHTS.DEFAULT_PRESET;

  if (preset === INSIGHTS.CUSTOM_PRESET) {
    const start = parseInsightsDay_(opts.start_date);
    const end = parseInsightsDay_(opts.end_date);
    if (start === null || end === null) {
      return { error: "A custom range needs start_date and end_date, written as YYYY-MM-DD." };
    }
    if (start > end) return { error: "start_date must be on or before end_date." };
    if (end > today) return { error: "end_date can't be after today." };
    if (end - start + 1 > INSIGHTS.MAX_RANGE_DAYS) {
      return { error: "Choose a range of ten years or less." };
    }
    return {
      preset: preset,
      start: start,
      end: end,
      label: dayNumberToDisplay_(start) + " to " + dayNumberToDisplay_(end),
    };
  }

  const known = INSIGHTS.PRESETS[preset];
  if (!known) {
    return {
      error:
        "Unknown preset. Use one of: " +
        Object.keys(INSIGHTS.PRESETS).concat([INSIGHTS.CUSTOM_PRESET]).join(", ") +
        ".",
    };
  }
  if (hasDates) {
    return { error: 'start_date and end_date only go with preset "custom".' };
  }
  let start;
  if (known.days === null) {
    // All time: from the first date in the Sheet, but at most ten years.
    const tenYearsAgo = today - INSIGHTS.MAX_RANGE_DAYS + 1;
    start = earliestDay === null ? today : Math.max(Math.min(earliestDay, today), tenYearsAgo);
  } else {
    start = today - known.days + 1;
  }
  return { preset: preset, start: start, end: today, label: known.label };
}

/** A "YYYY-MM-DD" option as a day number, or null when it is not a real date. */
function parseInsightsDay_(value) {
  if (typeof value !== "string") return null;
  const day = parseIsoDay_(value.trim());
  return day ? Date.UTC(day.year, day.month - 1, day.day) / 86400000 : null;
}

/** A day number written the South African way: "20/12/2026". */
function dayNumberToDisplay_(dayNumber) {
  const text = dayNumberToText_(dayNumber);
  return text.slice(8, 10) + "/" + text.slice(5, 7) + "/" + text.slice(0, 4);
}

/** "Last 90 days (22/09/2026 to 20/12/2026)", for the Audit Log. */
function describeInsightsRange_(range) {
  const span = dayNumberToDisplay_(range.start) + " to " + dayNumberToDisplay_(range.end);
  return range.preset === INSIGHTS.CUSTOM_PRESET
    ? "custom range " + span
    : range.label + " (" + span + ")";
}

/** The date_range block of both answers. */
function insightsRangeForPage_(range) {
  return {
    preset: range.preset,
    start_date: dayNumberToText_(range.start),
    end_date: dayNumberToText_(range.end),
    label: range.label,
  };
}

/**
 * Does the counting for both endpoints. It touches no Google service, so
 * the offline tests can call it with made-up rows and any "today".
 *
 * Every count is kept as a "bucket" (see addToBucket_): the label, and the
 * list of rows behind it. getInsightsData sends only the lengths of those
 * lists; getInsightsDrilldown sends one list.
 *
 * @param {Object} data   readInsightsTabs_()'s answer.
 * @param {Object} range  resolveInsightsRange_()'s answer.
 * @param {number} today  Today's day number.
 */
function buildInsights_(data, range, today) {
  const timeZone = data.timeZone;
  const patientsById = {};
  data.patients.forEach(function (p) {
    const id = cleanText_(p.patient_id);
    if (id) patientsById[id] = p;
  });

  // 1. Patient mix: active patients, as they are today.
  const levels = {};
  const causes = {};
  const notRecorded = {};
  data.patients.filter(isActive_).forEach(function (p) {
    const side = cleanText_(p.amputation_side);
    if (!side || side === NOT_RECORDED) addToBucket_(notRecorded, "side", p);

    // A Bilateral patient has a level for each side. A patient is counted
    // once under each level they have, so one with the same level on both
    // sides counts once there.
    const patientLevels = [cleanText_(p.amputation_level)];
    if (side === BILATERAL) patientLevels.push(cleanText_(p.second_side_level));
    let levelMissing = false;
    const counted = {};
    patientLevels.forEach(function (level) {
      if (!level || level === NOT_RECORDED) {
        levelMissing = true;
      } else if (!counted[level]) {
        counted[level] = true;
        addToBucket_(levels, level, p);
      }
    });
    if (levelMissing) addToBucket_(notRecorded, "level", p);

    const cause = cleanText_(p.amputation_cause).toLowerCase();
    if (!cause || cause === NOT_RECORDED.toLowerCase()) {
      addToBucket_(notRecorded, "cause", p);
    } else {
      addToBucket_(causes, cause, p);
    }
  });

  // 2. Device inventory. Status and type describe today; the reasons are
  // limited to devices whose status changed inside the range.
  const deviceTypes = {};
  const deviceStatuses = {};
  const reasons = {};
  data.devices.forEach(function (d) {
    const status = cleanText_(d.status) || NOT_RECORDED;
    addToBucket_(deviceStatuses, status, d);
    if (isDeviceInField_(d, data.devices, timeZone)) {
      addToBucket_(deviceTypes, cleanText_(d.device_type) || NOT_RECORDED, d);
    }
    if (INSIGHTS.LEFT_SERVICE_STATUSES.indexOf(status) !== -1) {
      const changed = toDayNumber_(d.status_change_date, timeZone);
      const inRange =
        changed === null
          ? range.preset === INSIGHTS.ALL_TIME_PRESET
          : changed >= range.start && changed <= range.end;
      if (inRange) addToBucket_(reasons, cleanText_(d.status_reason) || NOT_RECORDED, d);
    }
  });

  // 3. Operational health, one point per week.
  const calls = [];
  data.followups.forEach(function (f) {
    const attempted = toDayNumber_(f.contact_attempted_date, timeZone);
    if (attempted === null) return;
    calls.push({
      row: f,
      attempted: attempted,
      successful: cleanText_(f.contact_successful).toLowerCase() === "yes",
    });
  });
  const planned = groupPlannedContacts_(data.followups, patientsById, timeZone);
  const weeks = insightsWeeks_(range).map(function (week) {
    return countInsightsWeek_(week, calls, planned);
  });

  return {
    levels: levels,
    causes: causes,
    notRecorded: notRecorded,
    deviceTypes: deviceTypes,
    deviceStatuses: deviceStatuses,
    reasons: reasons,
    weeks: weeks,
    today: today,
  };
}

/**
 * Gathers follow-up rows into planned contacts, for ACTIVE patients only,
 * the same way the dashboard does (see the note above getDashboardData):
 * rows with the same patient, follow-up type and scheduled date are one
 * planned contact.
 *
 * closedDay is the first day a call on it reached the patient (a row with
 * contact_successful "yes"), or null while nobody has been reached. A "yes"
 * row with no contact_attempted_date counts as reached from the start,
 * because the day is not known (-Infinity).
 */
function groupPlannedContacts_(followups, patientsById, timeZone) {
  const planned = {};
  const order = [];
  followups.forEach(function (f) {
    const patient = patientsById[cleanText_(f.patient_id)];
    if (!patient || !isActive_(patient)) return;
    const scheduled = toDayNumber_(f.scheduled_date, timeZone);
    if (scheduled === null) return;
    const key = plannedContactKey_(f, scheduled);
    if (!planned[key]) {
      planned[key] = { row: f, patient: patient, scheduled: scheduled, closedDay: null };
      order.push(key);
    }
    if (cleanText_(f.contact_successful).toLowerCase() !== "yes") return;
    const attempted = toDayNumber_(f.contact_attempted_date, timeZone);
    const day = attempted === null ? -Infinity : attempted;
    const item = planned[key];
    if (item.closedDay === null || day < item.closedDay) item.closedDay = day;
  });
  return order.map(function (key) {
    return planned[key];
  });
}

/** The text that makes follow-up rows one planned contact (see buildDashboard_). */
function plannedContactKey_(followup, scheduledDay) {
  return [
    cleanText_(followup.patient_id),
    cleanText_(followup.followup_type).toLowerCase(),
    scheduledDay,
  ].join("|");
}

/**
 * The weeks of a range, Monday to Sunday, cut to the range at both ends:
 * [{ from, to }] as day numbers.
 */
function insightsWeeks_(range) {
  const weeks = [];
  // Day 0 (1 January 1970) was a Thursday, so (day + 3) mod 7 is 0 on a Monday.
  let monday = range.start - ((((range.start + 3) % 7) + 7) % 7);
  for (; monday <= range.end; monday += 7) {
    weeks.push({ from: Math.max(monday, range.start), to: Math.min(monday + 6, range.end) });
  }
  return weeks;
}

/**
 * The three weekly numbers for one week, each worked out as at the week's
 * last day (week.to):
 *  - success rate: calls in the 30 days up to that day (the dashboard's
 *    rule), so the last point matches the dashboard tile
 *  - overdue and critical: planned contacts more than 7 (or 21) days late
 *    that day with nobody reached by then
 *  - scheduled and completed: planned contacts due that week, and planned
 *    contacts first reached that week
 */
function countInsightsWeek_(week, calls, planned) {
  const windowStart = week.to - DASHBOARD.SUCCESS_RATE_WINDOW_DAYS;
  const windowCalls = calls.filter(function (c) {
    return c.attempted >= windowStart && c.attempted <= week.to;
  });
  const successes = windowCalls.filter(function (c) {
    return c.successful;
  }).length;

  const overdue = [];
  const critical = [];
  const scheduled = [];
  const completed = [];
  planned.forEach(function (item) {
    const openThen = item.closedDay === null || item.closedDay > week.to;
    const daysLate = week.to - item.scheduled;
    if (openThen && daysLate > DASHBOARD.OVERDUE_AFTER_DAYS) {
      overdue.push(item);
      if (daysLate > DASHBOARD.CRITICAL_AFTER_DAYS) critical.push(item);
    }
    if (item.scheduled >= week.from && item.scheduled <= week.to) scheduled.push(item);
    if (item.closedDay !== null && item.closedDay >= week.from && item.closedDay <= week.to) {
      completed.push(item);
    }
  });

  return {
    week_start: dayNumberToText_(week.from),
    calls: windowCalls,
    attempts: windowCalls.length,
    successes: successes,
    overdue: overdue,
    critical: critical,
    scheduled: scheduled,
    completed: completed,
  };
}

/**
 * True for a device a patient is using now: Active, or Replacement needed
 * with no replacement recorded yet. Its replacement is a later device of
 * the same patient, type and side (the rule the patient page uses in
 * isCurrentDevice, patient.js).
 */
function isDeviceInField_(device, devices, timeZone) {
  const status = cleanText_(device.status);
  if (INSIGHTS.IN_FIELD_STATUSES.indexOf(status) === -1) return false;
  if (status === "Active") return true;
  return !devices.some(function (other) {
    return (
      other !== device &&
      cleanText_(other.patient_id) === cleanText_(device.patient_id) &&
      cleanText_(other.device_type) === cleanText_(device.device_type) &&
      cleanText_(other.side) === cleanText_(device.side) &&
      isFittedLater_(other, device, timeZone)
    );
  });
}

/** True when device a was fitted after b, or on the same day and recorded after it. */
function isFittedLater_(a, b, timeZone) {
  const aDay = toDayNumber_(a.fitted_date, timeZone);
  const bDay = toDayNumber_(b.fitted_date, timeZone);
  if (aDay !== bDay) return (aDay === null ? -Infinity : aDay) > (bDay === null ? -Infinity : bDay);
  return momentOf_(a.created_at) > momentOf_(b.created_at);
}

/** A date cell or timestamp text as milliseconds, or 0 when it is neither. */
function momentOf_(value) {
  if (isDate_(value)) return value.getTime();
  const parsed = Date.parse(cleanText_(value));
  return isNaN(parsed) ? 0 : parsed;
}

/** Adds one row to the bucket called key, making the bucket the first time. */
function addToBucket_(buckets, key, row) {
  if (!buckets[key]) buckets[key] = [];
  buckets[key].push(row);
}

/**
 * The buckets as chart bars: [{ <labelField>: key, count }], biggest first,
 * and A to Z among equal counts so the order never jumps between loads.
 */
function bucketCounts_(buckets, labelField) {
  return Object.keys(buckets)
    .map(function (key) {
      const bar = {};
      bar[labelField] = key;
      bar.count = buckets[key].length;
      return bar;
    })
    .sort(function (a, b) {
      if (a.count !== b.count) return b.count - a.count;
      return a[labelField] < b[labelField] ? -1 : a[labelField] > b[labelField] ? 1 : 0;
    });
}

/** getInsightsData's answer: counts only, no rows. */
function summariseInsights_(built, range, data) {
  const notRecordedCounts = {};
  INSIGHTS_NOT_RECORDED_KEYS.forEach(function (key) {
    notRecordedCounts[key] = (built.notRecorded[key] || []).length;
  });
  return {
    ok: true,
    date_range: insightsRangeForPage_(range),
    patient_mix: {
      amputation_level_counts: bucketCounts_(built.levels, "level"),
      amputation_cause_counts: bucketCounts_(built.causes, "cause"),
      not_recorded_counts: notRecordedCounts,
    },
    device_inventory: {
      device_type_counts: bucketCounts_(built.deviceTypes, "type"),
      device_status_counts: bucketCounts_(built.deviceStatuses, "status"),
      abandonment_reason_counts: bucketCounts_(built.reasons, "reason"),
    },
    operational_health: {
      contact_success_rate_timeline: built.weeks.map(function (w) {
        return {
          week_start: w.week_start,
          rate_percent: w.attempts === 0 ? null : Math.round((w.successes / w.attempts) * 100),
          attempts: w.attempts,
          successes: w.successes,
        };
      }),
      overdue_timeline: built.weeks.map(function (w) {
        return {
          week_start: w.week_start,
          overdue_count: w.overdue.length,
          critical_count: w.critical.length,
        };
      }),
      followup_volume: built.weeks.map(function (w) {
        return {
          week_start: w.week_start,
          scheduled: w.scheduled.length,
          completed: w.completed.length,
        };
      }),
    },
    rows_aggregated: {
      patients: data.patients.length,
      followups: data.followups.length,
      devices: data.devices.length,
    },
    devices_tab_missing: data.devicesTabMissing,
    generated_at: null, // getInsightsData fills this in
  };
}

/**
 * The rows behind one bar: { kind, members }. A key that matches no bar
 * gives an empty list (the bar may have gone since the page loaded).
 * The segment must already have passed checkInsightsSegment_.
 */
function findInsightsSegment_(built, chart, key, series) {
  const weekly = function () {
    return built.weeks.filter(function (w) {
      return w.week_start === key;
    })[0];
  };
  if (chart === "amputation_level") return { kind: "patients", members: built.levels[key] || [] };
  if (chart === "amputation_cause") {
    return { kind: "patients", members: built.causes[key.toLowerCase()] || [] };
  }
  if (chart === "not_recorded") return { kind: "patients", members: built.notRecorded[key] || [] };
  if (chart === "device_type") return { kind: "devices", members: built.deviceTypes[key] || [] };
  if (chart === "device_status") {
    return { kind: "devices", members: built.deviceStatuses[key] || [] };
  }
  if (chart === "abandonment_reason") return { kind: "devices", members: built.reasons[key] || [] };
  const week = weekly();
  if (chart === "contact_success") return { kind: "calls", members: week ? week.calls : [] };
  // overdue (overdue or critical) and followup_volume (scheduled or completed)
  return { kind: "followups", members: week ? week[series] : [] };
}

/**
 * Turns the rows behind a bar into the drill-down list: who the patient is
 * (name, phone, practitioner, status) plus what that kind of row is about.
 * Sorted A to Z by name. Dates are "YYYY-MM-DD".
 */
function insightsDrilldownRows_(kind, members, data) {
  const timeZone = data.timeZone;
  const patientsById = {};
  data.patients.forEach(function (p) {
    const id = cleanText_(p.patient_id);
    if (id) patientsById[id] = p;
  });
  const day = function (value) {
    const n = toDayNumber_(value, timeZone);
    return n === null ? "" : dayNumberToText_(n);
  };
  const who = function (patientId, patient) {
    return {
      patient_id: cleanText_(patientId),
      full_name: patient ? cleanText_(patient.full_name) : "Unknown patient",
      primary_phone: patient ? cleanText_(patient.primary_phone) : "",
      assigned_practitioner: patient ? cleanText_(patient.assigned_practitioner) : "",
      patient_status: patient ? cleanText_(patient.status) : "",
    };
  };

  const rows = members.map(function (m) {
    if (kind === "patients") return who(m.patient_id, m);
    if (kind === "devices") {
      return Object.assign(who(m.patient_id, patientsById[cleanText_(m.patient_id)]), {
        device_id: cleanText_(m.device_id),
        device_type: cleanText_(m.device_type),
        side: cleanText_(m.side),
        device_status: cleanText_(m.status),
        status_reason: cleanText_(m.status_reason),
        fitted_date: day(m.fitted_date),
        status_change_date: day(m.status_change_date),
      });
    }
    if (kind === "calls") {
      return Object.assign(who(m.row.patient_id, patientsById[cleanText_(m.row.patient_id)]), {
        followup_type: cleanText_(m.row.followup_type),
        contact_attempted_date: dayNumberToText_(m.attempted),
        contact_successful: cleanText_(m.row.contact_successful).toLowerCase(),
      });
    }
    // followups: one planned contact
    return Object.assign(who(m.row.patient_id, m.patient), {
      followup_type: cleanText_(m.row.followup_type),
      scheduled_date: dayNumberToText_(m.scheduled),
      reached_date:
        m.closedDay === null || m.closedDay === -Infinity ? "" : dayNumberToText_(m.closedDay),
    });
  });
  rows.sort(function (a, b) {
    const nameA = a.full_name.toLowerCase();
    const nameB = b.full_name.toLowerCase();
    if (nameA !== nameB) return nameA < nameB ? -1 : 1;
    return a.patient_id < b.patient_id ? -1 : a.patient_id > b.patient_id ? 1 : 0;
  });
  return rows;
}

// ---------------------------------------------------------------------------
// 5. Who may use the web app
// ---------------------------------------------------------------------------
// How sign-in works, step by step:
//  1. On the dashboard page, the person presses "Sign in with Google".
//     Google gives the page an ID token: a long piece of text, signed by
//     Google, that says "this is name@example.com, signed in just now, for
//     the app with this client ID". It stops working after about an hour.
//  2. The page sends that token with every request (inside the POST body).
//  3. checkAccess_() asks Google whether the token is genuine and still valid,
//     checks it was made for OUR client ID, then looks the email up in the
//     Staff tab. Only then does the request go ahead.
//
// Every refusal has a "code" the dashboard page uses to decide what to show:
//   auth_required          no token, or Google did not accept it: sign in again
//   not_allowed            a real Google account, but not an active Staff member
//   server_not_configured  CONFIG.GOOGLE_CLIENT_ID is empty, so nobody gets in
//   bad_request            the request itself was malformed
//   use_post               someone opened the URL in a browser (doGet)

/**
 * Decides whether a request may go ahead.
 *
 * @param {string} idToken  The Google ID token the dashboard page sent.
 * @return {Object} { ok: true, email, role, via } when allowed, where via is
 *   "staff_tab" or "owner". Otherwise { ok: false, code, error } and, when we
 *   know who was refused, email.
 */
function checkAccess_(idToken) {
  if (isBlank_(CONFIG.GOOGLE_CLIENT_ID)) {
    return refusal_(
      "server_not_configured",
      "Sign-in is not set up on the server yet (GOOGLE_CLIENT_ID is empty in Code.gs)."
    );
  }
  if (isBlank_(idToken)) {
    return refusal_("auth_required", "Please sign in with Google to use the tracker.");
  }

  const claims = fetchTokenInfo_(String(idToken));
  const problem = findTokenProblem_(claims, CONFIG.GOOGLE_CLIENT_ID, Date.now() / 1000);
  if (problem) {
    return refusal_(
      "auth_required",
      "Your Google sign-in could not be accepted (" + problem + "). Please sign in again."
    );
  }

  const email = normaliseEmail_(claims.email);
  const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const staffSheet = spreadsheet.getSheetByName(CONFIG.STAFF_TAB);
  const members = staffSheet ? getRowsAsObjects_(staffSheet) : [];
  return decideAccess_(members, email, CONFIG.OWNER_EMAIL, Boolean(staffSheet));
}

/**
 * Asks Google to check a sign-in token. Google confirms the signature and the
 * expiry time itself, and sends back what is inside the token (its "claims").
 * Returns null when Google says the token is not valid.
 *
 * Apps Script has no way to check Google's signature on its own, which is
 * why we ask Google. This is one extra web call per request.
 */
function fetchTokenInfo_(idToken) {
  const response = UrlFetchApp.fetch(TOKENINFO_URL + "?id_token=" + encodeURIComponent(idToken), {
    muteHttpExceptions: true, // a 400 "invalid token" answer is returned, not thrown
  });
  if (response.getResponseCode() !== 200) return null;
  try {
    return JSON.parse(response.getContentText());
  } catch {
    // Not JSON, so treat it like any other "not valid" answer.
    return null;
  }
}

/**
 * Checks the claims Google sent back. Returns "" when they are fine, or a
 * short reason a person can read when they are not.
 *
 * Kept separate from fetchTokenInfo_ so the offline tests can feed it any
 * claims and any "now" without calling Google.
 *
 * @param {Object|null} claims   What Google sent back, or null.
 * @param {string} clientId      Our client ID; the token must be made for it.
 * @param {number} nowSeconds    The current time in seconds since 1 Jan 1970.
 */
function findTokenProblem_(claims, clientId, nowSeconds) {
  if (!claims) return "Google did not accept the token";
  // aud ("audience") is the app the token was made for. Without this check, a
  // token someone handed to ANY other website could be replayed here.
  if (claims.aud !== clientId) return "the token was made for a different app";
  if (GOOGLE_ISSUERS.indexOf(claims.iss) === -1) return "the token was not issued by Google";
  if (isBlank_(claims.email)) return "the token has no email address";
  // Google sends these two values as text, so compare them as text/numbers.
  if (String(claims.email_verified) !== "true") return "Google has not verified this email";
  if (!(Number(claims.exp) > nowSeconds)) return "the sign-in has expired";
  return "";
}

/**
 * Looks an email up in the Staff tab rows and decides. Touches no Google
 * service, so the offline tests can run it with made-up rows.
 *
 * The rules:
 *  - Exactly one row for the email, with active "yes" and role "admin" or
 *    "staff": allowed.
 *  - The email appears on more than one row: refused, because two rows can
 *    disagree (one active, one not) and we will not guess which one is right.
 *  - The owner's email is allowed even with no usable row (the lock-out
 *    safety net described at CONFIG.OWNER_EMAIL).
 *
 * @param {Object[]} members     Staff tab rows as objects.
 * @param {string} email         The signed-in email, already lower case.
 * @param {string} ownerEmail    CONFIG.OWNER_EMAIL.
 * @param {boolean} staffTabFound  False when the Staff tab does not exist.
 */
function decideAccess_(members, email, ownerEmail, staffTabFound) {
  const rows = members.filter(function (m) {
    return normaliseEmail_(m.email) === email;
  });
  const isOwner = email === normaliseEmail_(ownerEmail);

  if (rows.length === 1) {
    const row = rows[0];
    const role = cleanText_(row.role).toLowerCase();
    const active = cleanText_(row.active).toLowerCase() === "yes";
    if (active && STAFF_ROLES.indexOf(role) !== -1) {
      return { ok: true, email: email, role: role, via: "staff_tab" };
    }
  }
  if (isOwner) {
    return { ok: true, email: email, role: "admin", via: "owner" };
  }

  let reason;
  if (!staffTabFound) {
    reason = "the Staff tab has not been set up yet";
  } else if (rows.length === 0) {
    reason = "it is not on the Staff list";
  } else if (rows.length > 1) {
    reason = "it is on the Staff list more than once, so an admin needs to remove the extra rows";
  } else if (cleanText_(rows[0].active).toLowerCase() !== "yes") {
    reason = "it is marked as not active on the Staff list";
  } else {
    reason = 'its role on the Staff list is not "admin" or "staff"';
  }
  const refused = refusal_(
    "not_allowed",
    "The Google account " + email + " cannot use this tracker: " + reason + "."
  );
  refused.email = email;
  return refused;
}

/**
 * Writes a refused request to the Audit Log, as action "denied".
 *
 * Only called when Google confirmed who the person is. Requests with no token
 * or a fake one are refused without a log row, because anyone on the internet
 * can send those and could fill the Sheet with junk rows.
 *
 * A failure to write the log row never changes the answer: the request is
 * still refused.
 */
function recordDenied_(email, action, reason) {
  try {
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
      timestamp: new Date().toISOString(),
      user_email: email,
      action: "denied",
      patient_id: "",
      tab_affected: "",
      details: (cleanText_(action) || "no action") + " refused: " + reason,
    });
  } catch (err) {
    Logger.log("Could not write the denied entry to the Audit Log: " + err);
  }
}

/** A refusal answer: { ok: false, code, error }. */
function refusal_(code, error) {
  return { ok: false, code: code, error: error };
}

/** Lower case, no spaces at the ends, so "Name@Example.com " matches "name@example.com". */
function normaliseEmail_(value) {
  return cleanText_(value).toLowerCase();
}

// ---------------------------------------------------------------------------
// 6. Web entry points
// ---------------------------------------------------------------------------
/**
 * Google calls this automatically when someone sends an HTTP POST to the
 * deployed web app URL. Every request from the dashboard page and the
 * patient record page comes in here.
 * The body is JSON text, for example:
 *   {"action":"getDashboard","id_token":"eyJhbGciOi..."}
 *   {"action":"addPatient","id_token":"eyJhbGciOi...",
 *    "patient":{"full_name":"Test Person","primary_phone":"0820000000"}}
 *   {"action":"addFollowup","id_token":"eyJhbGciOi...",
 *    "followup":{"patient_id":"81dc...","scheduled_date":"2026-12-04",
 *                "followup_type":"week_2","contact_successful":"yes",
 *                "contact_method":"phone","contact_attempted_date":"2026-12-18"}}
 *   {"action":"getPatient","id_token":"eyJhbGciOi...","patient_id":"81dc..."}
 *   {"action":"updatePatient","id_token":"eyJhbGciOi...","patient_id":"81dc...",
 *    "changes":{"status":"inactive"}}
 *   {"action":"updateFollowup","id_token":"eyJhbGciOi...","followup_id":"4f2a...",
 *    "changes":{"notes_free_text":"Moved to the afternoon."}}
 *   {"action":"logAgainstFollowup","id_token":"eyJhbGciOi...","followup_id":"4f2a...",
 *    "contact":{"contact_successful":"yes","contact_method":"phone"}}
 *
 * Why POST for reading too: the token must travel with the request. In a GET
 * it would sit in the web address, and web addresses end up in server logs
 * and browser history. A custom header would trigger the browser's CORS
 * "may I?" check (a preflight), which Apps Script can't answer. A POST body
 * sent as plain text avoids both.
 */
function doPost(e) {
  const body = e && e.postData ? e.postData.contents : "";
  if (!body) {
    return jsonOutput_(refusal_("bad_request", "Empty request body. Send JSON."));
  }
  return jsonOutput_(handleRequest_(body));
}

/**
 * Checks who is asking, then does what they asked. Kept apart from doPost so
 * the offline tests can call it with a plain text body.
 */
function handleRequest_(body) {
  let request;
  try {
    request = JSON.parse(body);
  } catch (err) {
    return refusal_("bad_request", "Request body is not valid JSON: " + err.message);
  }
  if (!request || typeof request !== "object" || Array.isArray(request)) {
    return refusal_("bad_request", "Request body must be a JSON object.");
  }

  try {
    const access = checkAccess_(request.id_token);
    if (!access.ok) {
      if (access.email) recordDenied_(access.email, request.action, access.error);
      return access;
    }

    if (request.action === "getDashboard") {
      const data = getDashboardData();
      if (!data.ok) return data;
      // Logged before the data goes back: if the Audit Log can't be written,
      // this throws and the catch below answers with an error instead of
      // the patient list, so no unlogged read of patient data gets out.
      recordDashboardView_(access.email, data);
      data.signed_in_as = access.email;
      return data;
    }
    if (request.action === "getInsights") {
      // getInsightsData writes its own view_insights Audit Log row before
      // it answers (its answer holds counts only, no names).
      const insights = getInsightsData(request.options, access.email);
      if (insights.ok) insights.signed_in_as = access.email;
      return insights;
    }
    if (request.action === "getInsightsDrilldown") {
      // Holds names and phone numbers: logged as view_insights_drilldown
      // inside getInsightsDrilldown, before the list comes back.
      return getInsightsDrilldown(request.options, request.segment, access.email);
    }
    if (request.action === "addFollowup") {
      return addFollowup(request.followup, access.email);
    }
    if (request.action === "getPatient") {
      const record = getPatient(request.patient_id, access.email);
      if (record.ok) record.signed_in_as = access.email;
      return record;
    }
    if (request.action === "updatePatient") {
      return updatePatient(request.patient_id, request.changes, access.email);
    }
    if (request.action === "updateFollowup") {
      return updateFollowup(request.followup_id, request.changes, access.email);
    }
    if (request.action === "logAgainstFollowup") {
      return logAgainstFollowup(request.followup_id, request.contact, access.email);
    }
    if (request.action === "addDevice") {
      return addDevice(request.patient_id, request.device, access.email);
    }
    if (request.action === "updateDevice") {
      return updateDevice(request.device_id, request.changes, access.email);
    }
    // No action at all means addPatient: that is how requests looked before
    // there was more than one way to write, so older callers keep working.
    if (request.action === "addPatient" || isBlank_(request.action)) {
      return addPatient(request.patient, access.email);
    }
    return refusal_(
      "bad_request",
      'Unknown action. Use "getDashboard", "getInsights", "getInsightsDrilldown", "addPatient", ' +
        '"addFollowup", "getPatient", ' +
        '"updatePatient", "updateFollowup", "logAgainstFollowup", "addDevice" or "updateDevice".'
    );
  } catch (err) {
    // For example Google's token service or the Sheet could not be reached.
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Google calls this when someone opens the web app URL in a browser (an HTTP
 * GET). A browser address carries no sign-in token, so this always refuses
 * and shows no patient data. Seeing this refusal is how you check the
 * lock-down is live.
 */
function doGet() {
  return jsonOutput_(
    refusal_(
      "use_post",
      "This address only answers signed-in requests. Open the tracker's dashboard page and sign in with Google."
    )
  );
}

// ---------------------------------------------------------------------------
// 7. Date migration (run once from the editor)
// ---------------------------------------------------------------------------
/**
 * Run this once from the Apps Script editor after deploying this version.
 * It turns the dates that addPatient saved as text on the Patients tab
 * ("2025-07-24" and "2026-12-17T14:05:09.123Z") into real date cells, and
 * sets those columns to show dd/mm/yyyy.
 *
 * Safe to run again: a cell that already holds a date is skipped, so a
 * second run changes nothing. Blank cells are left blank. Text that is not a
 * date written as YYYY-MM-DD is left as it is and listed in the result as
 * "unreadable", so someone can fix it by hand.
 *
 * A column that belongs to a Google Sheets Table and has its own column
 * type (the Followups Table's scheduled_date is a Date column) keeps the
 * format of that type: Sheets does not let a script change it. Such columns
 * are listed in kept_table_format. Their values are still converted.
 *
 * @return {Object} { ok: true, changed, skipped, blank, unreadable,
 *   missing_columns, kept_table_format, format_problems } or { ok: false, error }
 */
function migrateTextDatesToRealDates() {
  return runDateMigration_(CONFIG.PATIENTS_TAB, PATIENT_DATE_COLUMNS);
}

/**
 * The same as migrateTextDatesToRealDates, for the Followups tab:
 * scheduled_date, contact_attempted_date and completed_at.
 */
function migrateFollowupDatesToRealDates() {
  return runDateMigration_(CONFIG.FOLLOWUPS_TAB, FOLLOWUP_DATE_COLUMNS);
}

/**
 * The same again, for the Audit Log tab's timestamp column. Rows written
 * before Session 8 hold their timestamp as text ("2026-12-17T18:22:40.482Z");
 * this turns them into real date and time cells, so the log sorts and
 * filters by time. Only the cell's type changes: each moment stays exactly
 * the same, and no other column is touched. Run it after the two above.
 *
 * @return {Object} the same result as migrateTextDatesToRealDates, with
 *   changed (cells converted) and skipped (already real dates).
 */
function migrateAuditLogTimestamps() {
  return runDateMigration_(CONFIG.AUDIT_TAB, AUDIT_DATE_COLUMNS);
}

/**
 * Does the work for both migration functions.
 *
 * Only cells that change are written, in runs of neighbouring rows, one call
 * per run. Cells that stay text are never rewritten: writing text back
 * through Apps Script would let Sheets reinterpret it (a phone number could
 * lose its leading 0).
 */
function runDateMigration_(tabName, columns) {
  try {
    const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
    const sheet = getTab_(spreadsheet, tabName);
    const timeZone = spreadsheet.getSpreadsheetTimeZone();
    const headers = getHeaders_(sheet);
    const lastRow = sheet.getLastRow();
    const values = lastRow < 2 ? [] : sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();

    const result = {
      ok: true,
      tab: tabName,
      changed: 0,
      skipped: 0,
      blank: 0,
      unreadable: [],
      missing_columns: [],
      kept_table_format: [],
      format_problems: [],
    };

    const formatFor = {};
    columns.dates.forEach(function (name) {
      formatFor[name] = DATE_FORMAT;
    });
    columns.timestamps.forEach(function (name) {
      formatFor[name] = TIMESTAMP_FORMAT;
    });

    // A column that is part of a Google Sheets Table and has its own type
    // (Edit column type) refuses any display format set by a script. Those
    // columns keep the format of their type, so the migration leaves them.
    const typedColumns = typedColumnsOnTab_(spreadsheet, sheet);

    // Pass 1: write the converted values.
    const foundColumns = []; // { name, index } for each column on the tab
    let pendingChanges = 0;
    Object.keys(formatFor).forEach(function (name) {
      const index = headers.indexOf(name);
      if (index === -1) {
        result.missing_columns.push(name);
        return;
      }
      foundColumns.push({ name: name, index: index });

      // Work out the new value of every cell in this column that changes.
      const changes = []; // { row, value } with row as the Sheet row number
      values.forEach(function (cells, i) {
        const cell = cells[index];
        if (isDate_(cell)) {
          result.skipped++;
        } else if (isBlank_(cell)) {
          result.blank++;
        } else {
          const asDate = isoTextToDate_(cleanText_(cell), timeZone);
          if (asDate) {
            changes.push({ row: i + 2, value: asDate });
          } else {
            result.unreadable.push({ row: i + 2, column: name, value: String(cell) });
          }
        }
      });
      writeRuns_(sheet, index + 1, changes);
      pendingChanges += changes.length;
    });

    // Save the values now. Apps Script holds writes back and sends them to
    // the Sheet in one batch, usually when the run ends. If Sheets refuses
    // anything in that batch, the whole batch is thrown away, values
    // included, and the error only shows in the log after the run. Sending
    // the values on their own first means a formatting problem in pass 2
    // can no longer undo them, and "changed" only counts what was saved.
    try {
      SpreadsheetApp.flush();
    } catch (err) {
      return {
        ok: false,
        error:
          "No dates were changed on the " +
          tabName +
          " tab, because Google Sheets refused the update: " +
          (err && err.message ? err.message : err),
      };
    }
    result.changed = pendingChanges;

    // Pass 2: show the whole column, down to the last row of the tab, as
    // dates, so rows added later look the same. Each column is saved on its
    // own (flush), so one refusal is reported and cannot undo the others.
    foundColumns.forEach(function (column) {
      if (typedColumns.indexOf(column.name) !== -1) {
        result.kept_table_format.push(column.name);
        return;
      }
      try {
        const rowsBelowHeader = Math.max(sheet.getMaxRows() - 1, 1);
        sheet
          .getRange(2, column.index + 1, rowsBelowHeader, 1)
          .setNumberFormat(formatFor[column.name]);
        SpreadsheetApp.flush();
      } catch (err) {
        result.format_problems.push(column.name + ": " + (err && err.message ? err.message : err));
      }
    });

    Logger.log(
      tabName +
        ": changed " +
        plural_(result.changed, "cell") +
        ", skipped " +
        result.skipped +
        " that were already dates, " +
        result.blank +
        " blank, " +
        result.unreadable.length +
        " unreadable." +
        (result.kept_table_format.length > 0
          ? " Kept the Table's own date format on: " + result.kept_table_format.join(", ") + "."
          : "")
    );
    Logger.log(JSON.stringify(result, null, 2));
    return result;
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

/**
 * Writes changed cells in one column. Neighbouring rows are written together
 * (rows 2, 3 and 4 in one call, row 9 in another), which is much faster than
 * one call per cell.
 */
function writeRuns_(sheet, columnNumber, changes) {
  let i = 0;
  while (i < changes.length) {
    let j = i;
    while (j + 1 < changes.length && changes[j + 1].row === changes[j].row + 1) j++;
    const run = changes.slice(i, j + 1).map(function (change) {
      return [change.value];
    });
    sheet.getRange(changes[i].row, columnNumber, run.length, 1).setValues(run);
    i = j + 1;
  }
}

// ---------------------------------------------------------------------------
// 7a. Amputation side and level split (Session 13, run once from the editor)
// ---------------------------------------------------------------------------
/**
 * Run this once from the Apps Script editor after deploying v11. It turns
 * the old single amputation_level column into the three columns described
 * at AMPUTATION_CHOICES, without losing anything:
 *
 *  1. The old amputation_level header is renamed amputation_level_legacy.
 *     Its values stay exactly as they were, for the record.
 *  2. Three new columns are inserted right after it: amputation_side,
 *     amputation_level and second_side_level, each with its dropdown
 *     (any other value is rejected by the Sheet).
 *  3. Each patient's old value is read and written into the new columns
 *     (see splitLegacyAmputation_). Anything it cannot read becomes
 *     "Not recorded", for a nurse to fix on the patient page.
 *
 * Safe to run again: steps 1 and 2 are skipped once done, and a patient
 * whose new columns already hold anything (from an earlier run, or a nurse's
 * edit) is never touched. A second run therefore changes nothing.
 *
 * One Audit Log row records the run: how many patients were split and how
 * many need a nurse to check them. It names no patient and no value.
 *
 * @return {Object} { ok: true, renamed_legacy_column, added_columns,
 *   split, already_done, needs_review } where needs_review lists the
 *   patient_id of every patient with "Not recorded" in a new column, or
 *   { ok: false, error }.
 */
function migratePatientAmputationFields() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(SCHEDULE.LOCK_WAIT_MS)) {
    const busy = {
      ok: false,
      error: "Another save or run was busy. Nothing changed: run it again.",
    };
    Logger.log(JSON.stringify(busy));
    return busy;
  }
  try {
    const result = runAmputationMigration_(
      SpreadsheetApp.openById(CONFIG.SHEET_ID),
      Session.getEffectiveUser().getEmail(),
      new Date().toISOString()
    );
    Logger.log(JSON.stringify(result, null, 2));
    return result;
  } catch (err) {
    const failed = { ok: false, error: String(err && err.message ? err.message : err) };
    Logger.log(JSON.stringify(failed));
    return failed;
  } finally {
    lock.releaseLock();
  }
}

/**
 * The work behind migratePatientAmputationFields(), with who and when passed
 * in so the offline tests can check exactly what is written.
 */
function runAmputationMigration_(spreadsheet, actorEmail, now) {
  const sheet = getTab_(spreadsheet, CONFIG.PATIENTS_TAB);
  const newColumns = Object.keys(AMPUTATION_CHOICES);
  let headers = getHeaders_(sheet);

  // Step 1: rename the old column, unless an earlier run already did.
  let renamed = false;
  if (headers.indexOf(LEGACY_AMPUTATION_COLUMN) === -1) {
    if (headers.indexOf("amputation_side") !== -1) {
      return {
        ok: false,
        error:
          "The Patients tab has amputation_side but no " +
          LEGACY_AMPUTATION_COLUMN +
          " column, so this does not look like the tab the migration expects. Nothing changed.",
      };
    }
    const oldIndex = headers.indexOf("amputation_level");
    if (oldIndex === -1) {
      return {
        ok: false,
        error: "The Patients tab has no amputation_level column to split. Nothing changed.",
      };
    }
    sheet.getRange(1, oldIndex + 1, 1, 1).setValues([[LEGACY_AMPUTATION_COLUMN]]);
    renamed = true;
    headers = getHeaders_(sheet);
  }

  // Step 2: add the three new columns right after the old one, unless they
  // are there. All three are added together, so either none or all exist.
  const added = newColumns.filter(function (name) {
    return headers.indexOf(name) === -1;
  });
  if (added.length !== 0 && added.length !== newColumns.length) {
    return {
      ok: false,
      error:
        "The Patients tab has only some of the new columns (missing: " +
        added.join(", ") +
        "). Add the missing headers by hand, or remove the others, then run this again.",
    };
  }
  if (added.length > 0) {
    const legacyColumn = headers.indexOf(LEGACY_AMPUTATION_COLUMN) + 1;
    sheet.insertColumnsAfter(legacyColumn, newColumns.length);
    sheet.getRange(1, legacyColumn + 1, 1, newColumns.length).setValues([newColumns]);
    headers = getHeaders_(sheet);
  }

  // Step 3: the dropdowns. Set on every run, so a run also repairs a
  // dropdown someone changed by hand.
  newColumns.forEach(function (name) {
    setListDropdown_(sheet, headers.indexOf(name) + 1, AMPUTATION_CHOICES[name]);
  });

  // Step 4: split each patient's old value. The whole block of the four
  // columns is read in one call and written back in one call.
  const legacyIndex = headers.indexOf(LEGACY_AMPUTATION_COLUMN);
  const idIndex = headers.indexOf("patient_id");
  const lastRow = sheet.getLastRow();
  const counts = { split: 0, already_done: 0 };
  const needsReview = [];
  if (lastRow >= 2) {
    const block = sheet.getRange(2, legacyIndex + 1, lastRow - 1, 4).getValues();
    const ids = sheet.getRange(2, idIndex + 1, lastRow - 1, 1).getValues();
    const updated = block.map(function (row, i) {
      const id = cleanText_(ids[i][0]);
      if (!id) return row.slice(1); // an empty row: leave it empty
      const current = row.slice(1);
      const filled = current.some(function (value) {
        return !isBlank_(value);
      });
      let split;
      if (filled) {
        counts.already_done++;
        split = current.map(cleanText_);
      } else {
        counts.split++;
        const parts = splitLegacyAmputation_(row[0]);
        split = [parts.amputation_side, parts.amputation_level, parts.second_side_level];
      }
      if (split.indexOf(NOT_RECORDED) !== -1) needsReview.push(id);
      return filled ? current : split;
    });
    // Columns after the old one hold the three new values. Only written when
    // something was split, so a second run writes nothing at all.
    if (counts.split > 0) {
      sheet.getRange(2, legacyIndex + 2, updated.length, 3).setValues(updated);
    }
  }
  SpreadsheetApp.flush();

  appendByHeaders_(getTab_(spreadsheet, CONFIG.AUDIT_TAB), {
    timestamp: now,
    user_email: actorEmail,
    action: "migrate_patients",
    patient_id: "",
    tab_affected: CONFIG.PATIENTS_TAB,
    details:
      "migratePatientAmputationFields (" +
      CONFIG.TENANT_NAME +
      "): split amputation_level into amputation_side, amputation_level and second_side_level for " +
      plural_(counts.split, "patient") +
      "; " +
      plural_(needsReview.length, "patient") +
      " with Not recorded to check",
  });

  return {
    ok: true,
    renamed_legacy_column: renamed,
    added_columns: added,
    split: counts.split,
    already_done: counts.already_done,
    needs_review: needsReview,
    message:
      counts.split === 0
        ? "Nothing to split: every patient already has the new amputation fields."
        : "Split " +
          plural_(counts.split, "patient") +
          ". Open each patient in needs_review on the patient page and fill in what is Not recorded.",
  };
}

/**
 * Reads one old amputation_level value and returns the three new fields:
 * { amputation_side, amputation_level, second_side_level }.
 *
 * It understands the old dropdown values ("transtibial", "transfemoral",
 * "bilateral", "upper limb", "other") and the usual ways people write a
 * level by hand: "Left transtibial", "below knee", "Right AK", "bilateral
 * transfemoral", "R transfemoral, L transtibial". What it cannot read
 * becomes "Not recorded", never a guess:
 *
 *   "transtibial"                    Not recorded / Transtibial (below knee) / blank
 *   "Left below knee"                Left / Transtibial (below knee) / blank
 *   "bilateral"                      Bilateral / Not recorded / Not recorded
 *   "bilateral transfemoral"         Bilateral / Transfemoral / Transfemoral
 *   "R transfemoral, L transtibial"  Bilateral / Transfemoral / Transtibial
 *   "upper limb", "", "knee"         Not recorded / Not recorded / blank
 *
 * second_side_level is only filled for a Bilateral patient. For a
 * Bilateral patient, amputation_level is the right side and
 * second_side_level the left side.
 */
function splitLegacyAmputation_(value) {
  const text = cleanText_(value).toLowerCase();
  const notRecorded = {
    amputation_side: NOT_RECORDED,
    amputation_level: NOT_RECORDED,
    second_side_level: "",
  };
  if (!text) return notRecorded;
  if (text === "other") {
    return { amputation_side: NOT_RECORDED, amputation_level: "Other", second_side_level: "" };
  }

  // Read each part ("R transfemoral, L transtibial" has two) for its side
  // and level.
  const parts = text.split(/[,;/&+]|\band\b/).map(function (part) {
    return { side: readSide_(part), level: readLevel_(part) };
  });
  const sides = parts
    .map(function (p) {
      return p.side;
    })
    .filter(Boolean);
  const levels = parts
    .map(function (p) {
      return p.level;
    })
    .filter(Boolean);
  const bilateral =
    sides.indexOf(BILATERAL) !== -1 ||
    (sides.indexOf("Left") !== -1 && sides.indexOf("Right") !== -1);

  if (!bilateral) {
    return {
      amputation_side: sides[0] || NOT_RECORDED,
      amputation_level: levels[0] || NOT_RECORDED,
      second_side_level: "",
    };
  }

  // Bilateral: amputation_level is the right side, second_side_level the
  // left. A level written against a side goes to that side; one level for
  // "bilateral" alone is taken as both sides.
  const levelFor = function (side) {
    const match = parts.filter(function (p) {
      return p.side === side && p.level;
    })[0];
    return match ? match.level : "";
  };
  const right = levelFor("Right");
  const left = levelFor("Left");
  const both = !right && !left && levels.length === 1 ? levels[0] : "";
  return {
    amputation_side: BILATERAL,
    amputation_level: right || both || NOT_RECORDED,
    second_side_level: left || both || NOT_RECORDED,
  };
}

/** The side named in a piece of text, or "" when none is. */
function readSide_(text) {
  if (/\bbilateral\b|\bboth\b|\bdouble\b/.test(text)) return BILATERAL;
  if (/\bleft\b|^\s*l\b/.test(text)) return "Left";
  if (/\bright\b|^\s*r\b/.test(text)) return "Right";
  return "";
}

/**
 * The amputation level named in a piece of text, or "" when none is. The
 * more specific names are checked first ("knee disarticulation" before
 * "knee", "hip disarticulation" before anything with "hip").
 */
function readLevel_(text) {
  const patterns = [
    ["Hemipelvectomy", /hemipelvectomy/],
    ["Hip disarticulation", /hip disartic/],
    ["Through knee / Knee disarticulation", /knee disartic|through[ -]knee/],
    ["Syme's / Ankle disarticulation", /syme|ankle disartic/],
    ["Shoulder disarticulation", /shoulder disartic/],
    ["Transfemoral (above knee)", /transfemoral|trans-femoral|above[ -]knee|\baka?\b/],
    ["Transtibial (below knee)", /transtibial|trans-tibial|below[ -]knee|\bbka?\b/],
    ["Transhumeral (above elbow)", /transhumeral|trans-humeral|above[ -]elbow/],
    ["Transradial (below elbow)", /transradial|trans-radial|below[ -]elbow/],
  ];
  for (let i = 0; i < patterns.length; i++) {
    if (patterns[i][1].test(text)) return patterns[i][0];
  }
  return "";
}

/**
 * Gives one column of a tab (every row under the header) a dropdown that
 * only accepts the values in list. Values typed by hand that are not on the
 * list are rejected by the Sheet.
 */
function setListDropdown_(sheet, columnNumber, list) {
  const rule = SpreadsheetApp.newDataValidation()
    .requireValueInList(list, true)
    .setAllowInvalid(false)
    .build();
  sheet.getRange(2, columnNumber, sheet.getMaxRows() - 1, 1).setDataValidation(rule);
}

// ---------------------------------------------------------------------------
// 7b. Devices tab setup (Session 13, run once from the editor)
// ---------------------------------------------------------------------------
/**
 * Run this once from the Apps Script editor, before migrating the patients
 * or opening the patient page on v11. It builds the Devices tab so it is
 * ready for data entry from the first row:
 *
 *  - the tab, with DEVICE_HEADERS in row 1, frozen;
 *  - a Google Sheets Table over it named "Devices", so new rows from
 *    addDevice land inside it (with banding and filters);
 *  - a dropdown on every category column (device_type, side, level,
 *    construction, status, status_reason), with the DEVICE_CHOICES lists;
 *  - fitted_date and status_change_date as Date columns, which show
 *    dd/mm/yyyy and give a date picker in the Sheet;
 *  - fitted_by limited to the emails on the Staff tab;
 *  - column widths that fit each heading and its usual values.
 *
 * Safe to run again: an existing tab and Table are kept as they are (with
 * any rows in them), and the fitted_by dropdown and the widths are set again.
 *
 * Uses the "Google Sheets API" advanced service (already switched on for
 * the Followups Table, see appsscript.json).
 *
 * @return {Object} { ok: true, created_tab, created_table, fitted_by_note }
 *   or { ok: false, error }.
 */
function setupDevicesTab() {
  try {
    const result = ensureDevicesTab_(SpreadsheetApp.openById(CONFIG.SHEET_ID));
    Logger.log(JSON.stringify(result, null, 2));
    return result;
  } catch (err) {
    const failed = { ok: false, error: String(err && err.message ? err.message : err) };
    Logger.log(JSON.stringify(failed));
    return failed;
  }
}

/** The work behind setupDevicesTab(), kept apart so the offline tests can call it. */
function ensureDevicesTab_(spreadsheet) {
  if (typeof Sheets === "undefined") {
    throw new Error(
      'The "Google Sheets API" advanced service is off. In the Apps Script editor, open ' +
        "Services, add Google Sheets API (version v4, identifier Sheets), then try again."
    );
  }

  // Step 1: the tab and its header row.
  let sheet = spreadsheet.getSheetByName(CONFIG.DEVICES_TAB);
  const createdTab = !sheet;
  if (createdTab) {
    sheet = spreadsheet.insertSheet(CONFIG.DEVICES_TAB);
    sheet
      .getRange(1, 1, 1, DEVICE_HEADERS.length)
      .setValues([DEVICE_HEADERS])
      .setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  const headers = getHeaders_(sheet);
  const wrongOrder = DEVICE_HEADERS.some(function (name, i) {
    return headers[i] !== name;
  });
  if (wrongOrder) {
    return {
      ok: false,
      error:
        "Row 1 of the Devices tab must be exactly: " +
        DEVICE_HEADERS.join(", ") +
        ". Fix row 1 (or delete the tab), then run setupDevicesTab again.",
    };
  }

  // Step 2: the Table, with its dropdown and date columns. The Table covers
  // the header row and one empty row, which addDevice fills first.
  const spreadsheetId = spreadsheet.getId();
  const createdTable = !findTable_(spreadsheetId, sheet.getSheetId());
  if (createdTable) {
    Sheets.Spreadsheets.batchUpdate(
      {
        requests: [
          {
            addTable: {
              table: {
                name: CONFIG.DEVICES_TAB,
                range: {
                  sheetId: sheet.getSheetId(),
                  startRowIndex: 0,
                  endRowIndex: Math.max(sheet.getLastRow(), 2),
                  startColumnIndex: 0,
                  endColumnIndex: DEVICE_HEADERS.length,
                },
                columnProperties: DEVICE_HEADERS.map(deviceColumnProperties_),
              },
            },
          },
        ],
      },
      spreadsheetId
    );
  }

  // Step 3: fitted_by only takes an email from the Staff tab's email
  // column. A Table dropdown can only hold a fixed list, so this is a Sheet
  // dropdown that reads the Staff tab, and stays right as staff change.
  // If Sheets refuses it on a Table column, the rest of the setup stands and
  // the reason comes back as a note (the server checks fitted_by anyway).
  let fittedByNote = "";
  try {
    const staffSheet = getTab_(spreadsheet, CONFIG.STAFF_TAB);
    const emailColumn = getHeaders_(staffSheet).indexOf("email") + 1;
    if (emailColumn === 0) throw new Error("the Staff tab has no email column");
    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInRange(
        staffSheet.getRange(2, emailColumn, staffSheet.getMaxRows() - 1, 1),
        true
      )
      .setAllowInvalid(false)
      .build();
    sheet
      .getRange(2, DEVICE_HEADERS.indexOf("fitted_by") + 1, sheet.getMaxRows() - 1, 1)
      .setDataValidation(rule);
    SpreadsheetApp.flush();
  } catch (err) {
    fittedByNote =
      "The fitted_by dropdown could not be set: " + (err && err.message ? err.message : err);
  }

  // Step 4: column widths.
  DEVICE_HEADERS.forEach(function (name, i) {
    sheet.setColumnWidth(i + 1, DEVICE_COLUMN_WIDTHS[name]);
  });

  return {
    ok: true,
    created_tab: createdTab,
    created_table: createdTable,
    fitted_by_note: fittedByNote,
    message:
      (createdTable ? "Devices tab and Table are ready." : "The Devices Table was already there.") +
      (fittedByNote ? " " + fittedByNote : ""),
  };
}

/**
 * How the Devices Table describes one column (Sheets API
 * TableColumnProperties): a Date column, a dropdown with its list, or a
 * plain column.
 */
function deviceColumnProperties_(name, index) {
  const column = { columnIndex: index, columnName: name };
  if (DEVICE_DATE_COLUMNS.dates.indexOf(name) !== -1) {
    column.columnType = "DATE";
  } else if (DEVICE_CHOICES[name]) {
    column.columnType = "DROPDOWN";
    column.dataValidationRule = {
      condition: {
        type: "ONE_OF_LIST",
        values: DEVICE_CHOICES[name].map(function (value) {
          return { userEnteredValue: value };
        }),
      },
    };
  }
  return column;
}

// ---------------------------------------------------------------------------
// 8. Editor tests
// ---------------------------------------------------------------------------
/**
 * Run this ONCE from the Apps Script editor, BEFORE deploying the sign-in
 * version of the web app. It is safe to run again: it never adds the owner
 * twice and never changes rows that are already there.
 *
 * It does three things:
 *  1. Creates the Staff tab with its six column headers, if it is missing.
 *  2. Adds the owner (CONFIG.OWNER_EMAIL) as an active admin, if their email
 *     is not on the tab yet.
 *  3. Prints what it did in the Execution log.
 *
 * Even without this row the owner can still get in (see CONFIG.OWNER_EMAIL),
 * but the row makes the Staff tab a true list of everyone with access.
 */
function setupStaffTab() {
  const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const result = ensureStaffTab_(
    spreadsheet,
    Session.getEffectiveUser().getEmail(),
    new Date().toISOString()
  );
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

/**
 * The work behind setupStaffTab(), with "who" and "when" passed in so the
 * offline tests can check exactly what is written.
 */
function ensureStaffTab_(spreadsheet, addedBy, now) {
  let sheet = spreadsheet.getSheetByName(CONFIG.STAFF_TAB);
  const createdTab = !sheet;
  if (createdTab) {
    sheet = spreadsheet.insertSheet(CONFIG.STAFF_TAB);
    // Same look as the other tabs: bold grey header row that stays on screen.
    sheet
      .getRange(1, 1, 1, STAFF_HEADERS.length)
      .setValues([STAFF_HEADERS])
      .setFontWeight("bold")
      .setBackground("#d9d9d9");
    sheet.setFrozenRows(1);
  }

  const headers = getHeaders_(sheet);
  const missingHeaders = STAFF_HEADERS.filter(function (h) {
    return headers.indexOf(h) === -1;
  });
  if (missingHeaders.length > 0) {
    return {
      ok: false,
      error:
        "The Staff tab is missing these column headers in row 1: " +
        missingHeaders.join(", ") +
        ". Fix row 1, then run setupStaffTab again.",
    };
  }

  const owner = normaliseEmail_(CONFIG.OWNER_EMAIL);
  const ownerRows = getRowsAsObjects_(sheet).filter(function (m) {
    return normaliseEmail_(m.email) === owner;
  });
  if (ownerRows.length === 0) {
    appendByHeaders_(sheet, {
      email: owner,
      full_name: CONFIG.OWNER_NAME,
      role: "admin",
      active: "yes",
      added_at: now,
      added_by: addedBy,
    });
  }

  return {
    ok: true,
    created_tab: createdTab,
    added_owner_row: ownerRows.length === 0,
    owner_email: owner,
    message:
      ownerRows.length === 0
        ? "Owner added to the Staff tab as an active admin."
        : "Owner was already on the Staff tab, so nothing was changed.",
  };
}

/**
 * Run this from the Apps Script editor after setupStaffTab(), before
 * redeploying. It prints whether the owner would be let in, and whether that
 * is thanks to their Staff tab row or only the owner safety net. It reads
 * only; nothing is written. It does not test Google sign-in itself (the
 * editor has no sign-in token); the live dashboard page does that.
 */
function testStaffAccess() {
  const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const staffSheet = spreadsheet.getSheetByName(CONFIG.STAFF_TAB);
  const members = staffSheet ? getRowsAsObjects_(staffSheet) : [];
  const result = decideAccess_(
    members,
    normaliseEmail_(CONFIG.OWNER_EMAIL),
    CONFIG.OWNER_EMAIL,
    Boolean(staffSheet)
  );
  result.client_id_set = !isBlank_(CONFIG.GOOGLE_CLIENT_ID);
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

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
    amputation_side: "Left",
    amputation_level: "Transtibial (below knee)",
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
 * Run this from the Apps Script editor after testAddPatient. It logs one
 * successful phone call for the first patient whose name starts with "TEST",
 * as an ad hoc follow-up scheduled for today, and prints the result. Check the
 * new row at the bottom of the Followups table and the create_followup row in
 * the Audit Log. Delete both afterwards if you like.
 */
function testAddFollowup() {
  const spreadsheet = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  const testPatient = getRowsAsObjects_(getTab_(spreadsheet, CONFIG.PATIENTS_TAB)).filter(
    function (p) {
      return cleanText_(p.full_name).indexOf("TEST") === 0;
    }
  )[0];
  if (!testPatient) {
    const missing = { ok: false, error: "No TEST patient found. Run testAddPatient first." };
    Logger.log(JSON.stringify(missing));
    return missing;
  }
  const today = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy-MM-dd");
  const result = addFollowup({
    patient_id: cleanText_(testPatient.patient_id),
    scheduled_date: today,
    followup_type: "ad_hoc",
    contact_attempted_date: today,
    contact_successful: "yes",
    contact_method: "phone",
    notes: "TEST follow-up from testAddFollowup",
  });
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

/**
 * Run this from the Apps Script editor to see the Insights page numbers for
 * the last 90 days. Like opening the page, it writes one view_insights row
 * to the Audit Log, in the owner's name.
 */
function testGetInsightsData() {
  const result = getInsightsData({ preset: "last_90_days" });
  Logger.log(JSON.stringify(result, null, 2));
  return result;
}

// ---------------------------------------------------------------------------
// 9. Private helpers
// ---------------------------------------------------------------------------
/**
 * A count with its word, singular or plural: plural_(1, "patient") is
 * "1 patient", plural_(0, "patient") is "0 patients". Every word used with
 * it so far takes an "s"; pass pluralWord for one that does not.
 */
function plural_(count, word, pluralWord) {
  return count + " " + (count === 1 ? word : pluralWord || word + "s");
}

/** A moment as its calendar day in timeZone, written "2026-12-18". */
function toDayText_(date, timeZone) {
  return Utilities.formatDate(date, timeZone, "yyyy-MM-dd");
}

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
 *
 * Date values become real date cells (see toCellValue_). Those cells are then
 * given the dd/mm/yyyy display format, so a new row looks like the rows that
 * the date migration (section 7) already formatted.
 */
function appendByHeaders_(sheet, record) {
  const headers = getHeaders_(sheet);
  const timeZone = sheet.getParent().getSpreadsheetTimeZone();
  const row = headers.map(function (key) {
    return Object.prototype.hasOwnProperty.call(record, key)
      ? toCellValue_(record[key], timeZone)
      : "";
  });
  sheet.appendRow(row);
  formatDateCellsInRow_(sheet, sheet.getLastRow(), row, record, headers);
}

/**
 * Gives the date cells of one row their display format: dd/mm/yyyy for a
 * date, dd/mm/yyyy hh:mm:ss for a timestamp. Only cells that hold a Date are
 * touched, in at most two calls (one per format).
 *
 * If two requests append at the same moment, getLastRow() could point at the
 * other request's row. That row's cell in the same column is the same kind
 * of date, so the format is still right; at worst one row keeps the format
 * the migration gave the whole column.
 */
function formatDateCellsInRow_(sheet, rowNumber, row, record, headers) {
  const byFormat = {};
  row.forEach(function (value, i) {
    if (!isDate_(value)) return;
    const format = isIsoDay_(record[headers[i]]) ? DATE_FORMAT : TIMESTAMP_FORMAT;
    (byFormat[format] = byFormat[format] || []).push(columnLetter_(i + 1) + rowNumber);
  });
  Object.keys(byFormat).forEach(function (format) {
    sheet.getRangeList(byFormat[format]).setNumberFormat(format);
  });
}

/**
 * Adds one row to a tab that is a Google Sheets Table (Format > Convert to
 * table), keeping the new row INSIDE the Table. The Followups tab is one.
 *
 * Why not appendRow: appendRow writes to the first empty row under all the
 * data, and Sheets does not count that row as part of the Table. The row
 * would sit just below the Table, without its dropdowns, date column type or
 * banding. The Sheets API's appendCells request takes a tableId and adds the
 * row to the Table itself (into its first empty row, or a new row at its end).
 * That request is only in the Sheets API, so it runs through the "Sheets"
 * advanced service switched on in appsscript.json.
 *
 * Only values are sent, not display formats. A Table column with its own
 * type (Edit column type, like the Date type on scheduled_date) refuses any
 * format sent by a script, and that refusal would cancel the whole request,
 * row included. So the row goes in with values only, and the date columns
 * that have no type of their own get dd/mm/yyyy afterwards, in a separate
 * step that cannot undo the row (formatNewTableRows_).
 *
 * idColumn names the column that identifies the new row (for example
 * followup_id), so that step can find it.
 *
 * A tab without a Table falls back to appendByHeaders_, so the function also
 * works on a copy of the Sheet that was never converted.
 *
 * @return {string} "" when all went well, or a note about a display format
 *   that could not be set (the row itself was saved).
 */
function appendRowKeepingTable_(spreadsheet, sheet, record, idColumn) {
  return appendRowsKeepingTable_(spreadsheet, sheet, [record], idColumn);
}

/**
 * appendRowKeepingTable_ for several rows at once, in one request to Sheets
 * (scheduleFollowups adds dozens on its first run). Each record must carry
 * its own id in idColumn.
 */
function appendRowsKeepingTable_(spreadsheet, sheet, records, idColumn) {
  if (typeof Sheets === "undefined") {
    throw new Error(
      'The "Google Sheets API" advanced service is off. In the Apps Script editor, open ' +
        "Services, add Google Sheets API (version v4, identifier Sheets), then try again."
    );
  }
  const spreadsheetId = spreadsheet.getId();
  const table = findTable_(spreadsheetId, sheet.getSheetId());
  if (!table) {
    records.forEach(function (record) {
      appendByHeaders_(sheet, record);
    });
    return "";
  }

  // Column names in the Table's own order. Each Table column carries its
  // header name, so the row is built by name, like appendByHeaders_ does.
  const columnNames = (table.columnProperties || []).map(function (column) {
    return String(column.columnName || "").trim();
  });
  const names = columnNames.length > 0 ? columnNames : getHeaders_(sheet);
  const timeZone = spreadsheet.getSpreadsheetTimeZone();
  const rows = records.map(function (record) {
    return {
      values: names.map(function (name) {
        return Object.prototype.hasOwnProperty.call(record, name)
          ? toCellData_(record[name], timeZone)
          : {};
      }),
    };
  });

  Sheets.Spreadsheets.batchUpdate(
    {
      requests: [
        {
          appendCells: {
            // The API checks sheetId even when tableId is given. Left out, it
            // means the tab with id 0 (usually the first tab), which is not
            // Followups, and Sheets answers "No grid with id: 0".
            sheetId: sheet.getSheetId(),
            tableId: table.tableId,
            rows: rows,
            fields: "userEnteredValue",
          },
        },
      ],
    },
    spreadsheetId
  );
  return formatNewTableRows_(sheet, records, idColumn, typedColumnNames_(table), timeZone);
}

/**
 * Gives the date cells of rows just added to a Table their display format
 * (dd/mm/yyyy, or dd/mm/yyyy hh:mm:ss for a timestamp), skipping the Table
 * columns that have a type of their own. Each row is found by its id.
 *
 * The rows are already saved when this runs. If Sheets refuses a format, the
 * refusal is caught here (flush sends the change straight away, so the
 * refusal cannot surface later and cancel the Audit Log row written next)
 * and returned as a note.
 */
function formatNewTableRows_(sheet, records, idColumn, typedColumns, timeZone) {
  const headers = getHeaders_(sheet);
  const idIndex = headers.indexOf(idColumn);
  if (!idColumn || idIndex === -1) return "";
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return "";

  // Sheet row number of each id, read in one call. Searching from the bottom
  // up means a (very unlikely) repeated id resolves to the newest row.
  const ids = sheet.getRange(2, idIndex + 1, lastRow - 1, 1).getValues();
  const rowNumberById = {};
  for (let i = ids.length - 1; i >= 0; i--) {
    const id = String(ids[i][0]);
    if (!rowNumberById[id]) rowNumberById[id] = i + 2;
  }

  const byFormat = {};
  records.forEach(function (record) {
    const rowNumber = rowNumberById[String(record[idColumn])];
    if (!rowNumber) return;
    headers.forEach(function (name, i) {
      if (typedColumns.indexOf(name) !== -1) return;
      if (!Object.prototype.hasOwnProperty.call(record, name)) return;
      const text = isDate_(record[name]) ? "" : String(record[name]).trim();
      let format = "";
      if (isIsoDay_(text)) format = DATE_FORMAT;
      else if (isoTextToDate_(text, timeZone)) format = TIMESTAMP_FORMAT;
      if (!format) return;
      (byFormat[format] = byFormat[format] || []).push(columnLetter_(i + 1) + rowNumber);
    });
  });
  try {
    Object.keys(byFormat).forEach(function (format) {
      sheet.getRangeList(byFormat[format]).setNumberFormat(format);
    });
    SpreadsheetApp.flush();
    return "";
  } catch (err) {
    const note =
      (records.length === 1
        ? "The row was saved, but its date display format could not be set: "
        : "The rows were saved, but their date display format could not be set: ") +
      (err && err.message ? err.message : err);
    Logger.log(note);
    return note;
  }
}

/**
 * The names of a Table's columns that have a type of their own (set with
 * Edit column type in Sheets), as the Sheets API lists them. Sheets does not
 * let a script set the display format of cells in those columns.
 */
function typedColumnNames_(table) {
  return ((table && table.columnProperties) || [])
    .filter(function (column) {
      return column.columnType && column.columnType !== "COLUMN_TYPE_UNSPECIFIED";
    })
    .map(function (column) {
      return String(column.columnName || "").trim();
    });
}

/**
 * typedColumnNames_ for the Table on a tab, or [] when the tab has no Table
 * or the Sheets advanced service is off or cannot be reached. With [] the
 * migration still tries every column and reports any refusal.
 */
function typedColumnsOnTab_(spreadsheet, sheet) {
  if (typeof Sheets === "undefined") return [];
  try {
    return typedColumnNames_(findTable_(spreadsheet.getId(), sheet.getSheetId()));
  } catch (err) {
    Logger.log(
      "Could not read the Table column types: " + (err && err.message ? err.message : err)
    );
    return [];
  }
}

/** The first Table on a tab, as the Sheets API describes it, or null. */
function findTable_(spreadsheetId, sheetId) {
  const info = Sheets.Spreadsheets.get(spreadsheetId, {
    fields: "sheets(properties(sheetId),tables(tableId,name,columnProperties))",
  });
  const tab = (info.sheets || []).filter(function (s) {
    return s.properties && s.properties.sheetId === sheetId;
  })[0];
  return tab && tab.tables && tab.tables.length > 0 ? tab.tables[0] : null;
}

/**
 * Prepares one value for the Sheets API (a "CellData" object holding only a
 * value), the way toCellValue_ does for appendRow:
 *  - "YYYY-MM-DD" becomes the date serial for exactly that day. The API takes
 *    dates as a serial number: days since 30 December 1899, the start of
 *    Sheets' calendar. A whole day has no time, so no time zone is involved
 *    and the day cannot shift.
 *  - A UTC timestamp becomes the serial for the Johannesburg clock time
 *    (timeZone) at that moment.
 *    The display format (dd/mm/yyyy) is not sent here; see
 *    appendRowKeepingTable_ for why and where it is set.
 *  - Other text is sent as stringValue. The API stores a stringValue exactly
 *    as text and never runs it as a formula, so no apostrophe is needed and
 *    leading zeros on phone numbers stay.
 */
function toCellData_(value, timeZone) {
  if (value === undefined || value === null) return {};
  if (typeof value === "number") return { userEnteredValue: { numberValue: value } };
  if (typeof value === "boolean") return { userEnteredValue: { boolValue: value } };
  const text = isDate_(value) ? value.toISOString() : String(value).trim();
  if (text === "") return {};

  const day = parseIsoDay_(text);
  if (day) {
    const serial = Date.UTC(day.year, day.month - 1, day.day) / 86400000 + SHEETS_EPOCH_OFFSET_DAYS;
    return { userEnteredValue: { numberValue: serial } };
  }
  const moment = isoTextToDate_(text, timeZone);
  if (moment) {
    const localMs = moment.getTime() + timeZoneOffsetMinutes_(moment, timeZone) * 60000;
    return { userEnteredValue: { numberValue: localMs / 86400000 + SHEETS_EPOCH_OFFSET_DAYS } };
  }
  return { userEnteredValue: { stringValue: text } };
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
 * Prepares one value for a cell written with appendRow or setValues.
 *  - Text shaped like a date, "2026-12-18", becomes a real date: midnight on
 *    that day in timeZone (the spreadsheet's time zone, Africa/Johannesburg).
 *    Midnight in Johannesburg is 22:00 UTC the day before, so a plain
 *    new Date("2026-12-18") (midnight UTC) would be the wrong instant; see
 *    dateAtMidnight_.
 *  - Text shaped like a UTC timestamp, "2026-12-18T07:30:00.000Z" (what
 *    new Date().toISOString() gives), becomes a real date and time.
 *  - A Date is stored as it is.
 *  - Any other text is trimmed and given a leading apostrophe ('), which
 *    tells Sheets "store this exactly as text". That keeps the leading 0 on
 *    phone numbers like 0820000000, and stops text that starts with = from
 *    being run as a formula (a known attack called formula injection).
 *    Text that looks like a date but is not a real one, like "2026-02-30",
 *    is kept as text too.
 *  - Numbers and true/false are stored as they are.
 *  - Empty values become an empty cell.
 */
function toCellValue_(value, timeZone) {
  if (value === undefined || value === null) return "";
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (isDate_(value)) return value;
  const text = String(value).trim();
  if (text === "") return "";
  const asDate = isoTextToDate_(text, timeZone);
  return asDate || "'" + text;
}

/** True for a real JavaScript Date that holds a valid moment. */
function isDate_(value) {
  return Object.prototype.toString.call(value) === "[object Date]" && !isNaN(value.getTime());
}

/** True for text written exactly as YYYY-MM-DD (an apostrophe in front is ignored). */
function isIsoDay_(value) {
  return typeof value === "string" && ISO_DAY_PATTERN.test(cleanText_(value));
}

/**
 * Reads "YYYY-MM-DD" text. Returns { year, month, day } when it is a real
 * calendar date, or null (for any other text, or a date like 2026-02-30).
 */
function parseIsoDay_(text) {
  if (!ISO_DAY_PATTERN.test(text)) return null;
  const year = Number(text.slice(0, 4));
  const month = Number(text.slice(5, 7));
  const day = Number(text.slice(8, 10));
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1) return null;
  if (check.getUTCDate() !== day) return null;
  return { year: year, month: month, day: day };
}

/**
 * Turns date or timestamp text into a Date, or gives null when the text is
 * neither (it then stays text). Used when writing rows and by the migration.
 */
function isoTextToDate_(text, timeZone) {
  const day = parseIsoDay_(text);
  if (day) return dateAtMidnight_(day, timeZone);
  if (ISO_TIMESTAMP_PATTERN.test(text) && parseIsoDay_(text.slice(0, 10))) {
    const moment = new Date(text);
    return isNaN(moment.getTime()) ? null : moment;
  }
  return null;
}

/**
 * The moment that is midnight at the start of a calendar day in timeZone.
 * Sheets shows a Date in the spreadsheet's time zone, so this is the Date
 * that shows as exactly that day, for example 24/07/2025 and never
 * 23/07/2025.
 *
 * How: start from midnight UTC on that day, then move back by the zone's
 * offset from UTC (2 hours for South Africa). The offset is checked a second
 * time at the result, for zones whose clocks change for daylight saving.
 */
function dateAtMidnight_(day, timeZone) {
  const midnightUtc = Date.UTC(day.year, day.month - 1, day.day);
  let offset = timeZoneOffsetMinutes_(new Date(midnightUtc), timeZone);
  let moment = midnightUtc - offset * 60000;
  const offsetThen = timeZoneOffsetMinutes_(new Date(moment), timeZone);
  if (offsetThen !== offset) {
    offset = offsetThen;
    moment = midnightUtc - offset * 60000;
  }
  return new Date(moment);
}

/**
 * How many minutes timeZone is ahead of UTC at a moment: 120 for
 * Africa/Johannesburg. Utilities.formatDate with the pattern "Z" gives the
 * offset as text like "+0200".
 */
function timeZoneOffsetMinutes_(date, timeZone) {
  const text = Utilities.formatDate(date, timeZone, "Z");
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(text);
  if (!match) throw new Error("Could not read the time zone offset for " + timeZone + ".");
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === "-" ? -minutes : minutes;
}

/** Column number to letters: 1 is A, 26 is Z, 27 is AA. */
function columnLetter_(columnNumber) {
  let letters = "";
  let n = columnNumber;
  while (n > 0) {
    const remainder = (n - 1) % 26;
    letters = String.fromCharCode(65 + remainder) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}
