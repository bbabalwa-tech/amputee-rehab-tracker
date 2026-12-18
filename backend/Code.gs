/**
 * Amputee Rehab Tracker Backend
 *
 * This is the server side of the tracker. It runs on Google's servers as a
 * standalone Apps Script project (not attached to the Sheet), opens the
 * client's Google Sheet by its ID, and reads and writes patients there.
 *
 * Who may use it: every web request must carry a Google sign-in token, and
 * the email address inside that token must be on the Staff tab with
 * active "yes" (section 4). Requests without one are refused.
 *
 * What is in this file:
 *   CONFIG                  settings for one client (which Sheet, which tabs, sign-in)
 *   addPatient()            checks and saves one new patient, then writes an audit entry
 *   getDashboardData()      reads both tabs and works out the dashboard numbers
 *   checkAccess_()          checks the sign-in token and the Staff tab
 *   doPost()                web entry point: every request from the dashboard page
 *   doGet()                 web entry point for opening the URL in a browser: always refuses
 *   setupStaffTab()         editor button: creates the Staff tab and adds the owner
 *   testStaffAccess()       editor button: prints whether the owner is allowed in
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
  STAFF_TAB: "Staff",
  TENANT_NAME: "Demo Clinic",

  // The OAuth client ID created in Google Cloud for the dashboard page (see
  // backend/DEPLOYMENT.md). It is not a secret: the dashboard page shows it to
  // every visitor. It must be the same value as GOOGLE_CLIENT_ID in app.js.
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

    // Step 3: copy the caller's fields, then set the server-filled ones.
    const now = new Date().toISOString(); // e.g. 2026-12-17T14:05:09.123Z (UTC time)
    // The web app runs as the owner, so Session would always give the
    // owner's email. The signed-in person's email comes in as actorEmail.
    const userEmail = actorEmail || Session.getEffectiveUser().getEmail();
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
 * The queues, by how many days late an open follow-up is:
 *   due soon       0 to 7 days ahead (due today counts here)
 *   recently due   1 to 7 days late: a count to watch, not on the table yet
 *   overdue        more than 7 days late, with in trouble (more than 21)
 *                  as part of it; these are the rows of the overdue table
 *
 * Only ACTIVE patients' follow-ups go into due soon, recently due, overdue,
 * in trouble and the overdue table. A patient marked inactive, deceased or
 * lost_to_follow_up never appears there, so nobody is asked to phone them or
 * their family. The success rate still counts every attempt that was made.
 *
 * @return {Object} { ok: true, total_active_patients, due_soon, recently_due,
 *   overdue_count, in_trouble_count, contact_success_rate_30d, overdue_patients,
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
  let recentlyDue = 0;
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

    // The queues only look at open follow-ups with a scheduled date,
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
    if (daysLate >= 1 && daysLate <= DASHBOARD.RECENTLY_DUE_LOOKBACK_DAYS) {
      recentlyDue++;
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
    recently_due: recentlyDue,
    overdue_count: overdue,
    in_trouble_count: inTrouble,
    contact_success_rate_30d:
      attempts30d === 0 ? null : Math.round((successes30d / attempts30d) * 100),
    overdue_patients: overdueRows.slice(0, DASHBOARD.MAX_OVERDUE_ROWS),
    generated_at: null, // getDashboardData() fills this in
  };
}

// ---------------------------------------------------------------------------
// 4. Who may use the web app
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
// 5. Web entry points
// ---------------------------------------------------------------------------
/**
 * Google calls this automatically when someone sends an HTTP POST to the
 * deployed web app URL. Every request from the dashboard page comes in here.
 * The body is JSON text, for example:
 *   {"action":"getDashboard","id_token":"eyJhbGciOi..."}
 *   {"action":"addPatient","id_token":"eyJhbGciOi...",
 *    "patient":{"full_name":"Test Person","primary_phone":"0820000000"}}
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
      if (data.ok) data.signed_in_as = access.email;
      return data;
    }
    if (request.action === "addPatient") {
      return addPatient(request.patient, access.email);
    }
    return refusal_("bad_request", 'Unknown action. Use "getDashboard" or "addPatient".');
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
// 6. Editor tests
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
// 7. Private helpers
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
