/**
 * Offline tests for sign-in and the Staff tab allow list in backend/Code.gs.
 *
 * Run from the repo folder:   npm test
 * Needs Node.js 18 or newer. No Google account or internet needed: Google's
 * token check is replaced by a pretend one that answers from a table below.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCode } = require("./load-code");

const NOW = new Date("2026-12-17T10:00:00+02:00");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const CLIENT_ID = "test-client.apps.googleusercontent.com";
const OWNER = "blossworkflows@gmail.com";

const STAFF_HEADERS = ["email", "full_name", "role", "active", "added_at", "added_by"];
const AUDIT_HEADERS = [
  "timestamp",
  "user_email",
  "action",
  "patient_id",
  "tab_affected",
  "details",
];
const PATIENT_HEADERS = ["patient_id", "full_name", "primary_phone", "status", "created_by"];
const FOLLOWUP_HEADERS = ["followup_id", "patient_id", "scheduled_date", "contact_successful"];

/** What Google's token check would send back for a good token for `email`. */
function goodClaims(email, overrides) {
  return Object.assign(
    {
      iss: "https://accounts.google.com",
      aud: CLIENT_ID,
      email: email,
      email_verified: "true",
      exp: String(NOW_SECONDS + 3000),
    },
    overrides || {}
  );
}

/**
 * Pretend Google: the token "token-for:<email>" is valid for that email, and
 * any other token is refused, just like the real service refuses fakes.
 */
function fakeGoogle(token) {
  const prefix = "token-for:";
  if (token.indexOf(prefix) !== 0) return { code: 400, body: '{"error":"invalid_token"}' };
  return { code: 200, body: JSON.stringify(goodClaims(token.slice(prefix.length))) };
}

/** Loads Code.gs with a Staff tab holding `staffRows` (or no Staff tab if null). */
function setup(staffRows, extra) {
  const tabs = {
    Patients: [PATIENT_HEADERS],
    Followups: [FOLLOWUP_HEADERS],
    "Audit Log": [AUDIT_HEADERS],
  };
  if (staffRows) tabs.Staff = [STAFF_HEADERS].concat(staffRows);
  return loadCode(
    Object.assign(
      { now: NOW, tabs: tabs, config: { GOOGLE_CLIENT_ID: CLIENT_ID }, tokenInfo: fakeGoogle },
      extra || {}
    )
  );
}

function staffRow(email, role, active) {
  return [email, "Name", role, active, "2026-12-17T08:00:00.000Z", OWNER];
}

/** Sends a POST body through doPost and returns the parsed JSON answer. */
function post(code, body) {
  const output = code.doPost({ postData: { contents: JSON.stringify(body) } });
  return JSON.parse(output.getContent());
}

const plain = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------------------
// Checking the token's contents
// ---------------------------------------------------------------------------
test("token check: good claims pass", () => {
  const code = setup([]);
  assert.equal(code.findTokenProblem_(goodClaims("a@b.com"), CLIENT_ID, NOW_SECONDS), "");
});

test("token check: each bad claim is refused with its own reason", () => {
  const code = setup([]);
  const check = (overrides) =>
    code.findTokenProblem_(goodClaims("a@b.com", overrides), CLIENT_ID, NOW_SECONDS);
  assert.match(code.findTokenProblem_(null, CLIENT_ID, NOW_SECONDS), /did not accept/);
  assert.match(check({ aud: "someone-elses-app" }), /different app/);
  assert.match(check({ iss: "evil.example.com" }), /not issued by Google/);
  assert.match(check({ email: "" }), /no email/);
  assert.match(check({ email_verified: "false" }), /not verified/);
  assert.match(check({ exp: String(NOW_SECONDS - 1) }), /expired/);
  assert.match(check({ exp: String(NOW_SECONDS) }), /expired/);
});

// ---------------------------------------------------------------------------
// The Staff tab rules
// ---------------------------------------------------------------------------
test("staff list: active admin and active staff are both allowed", () => {
  const code = setup([]);
  const members = [
    { email: "admin@clinic.org", role: "admin", active: "yes" },
    { email: "nurse@clinic.org", role: "staff", active: "yes" },
  ];
  const admin = plain(code.decideAccess_(members, "admin@clinic.org", OWNER, true));
  const nurse = plain(code.decideAccess_(members, "nurse@clinic.org", OWNER, true));
  assert.deepEqual(admin, { ok: true, email: "admin@clinic.org", role: "admin", via: "staff_tab" });
  assert.deepEqual(nurse, { ok: true, email: "nurse@clinic.org", role: "staff", via: "staff_tab" });
});

test("staff list: capitals and spaces in the Sheet don't matter", () => {
  const code = setup([]);
  const members = [{ email: "  Nurse@Clinic.ORG ", role: " Staff", active: "YES " }];
  assert.equal(code.decideAccess_(members, "nurse@clinic.org", OWNER, true).ok, true);
});

test("staff list: not listed, inactive, wrong role, or listed twice are refused", () => {
  const code = setup([]);
  const members = [
    { email: "gone@clinic.org", role: "staff", active: "no" },
    { email: "odd@clinic.org", role: "manager", active: "yes" },
    { email: "twice@clinic.org", role: "staff", active: "yes" },
    { email: "twice@clinic.org", role: "staff", active: "no" },
  ];
  const decide = (email) => plain(code.decideAccess_(members, email, OWNER, true));
  assert.match(decide("stranger@gmail.com").error, /not on the Staff list/);
  assert.match(decide("gone@clinic.org").error, /not active/);
  assert.match(decide("odd@clinic.org").error, /role/);
  assert.match(decide("twice@clinic.org").error, /more than once/);
  ["stranger@gmail.com", "gone@clinic.org", "odd@clinic.org", "twice@clinic.org"].forEach((e) => {
    const result = decide(e);
    assert.equal(result.ok, false);
    assert.equal(result.code, "not_allowed");
    assert.equal(result.email, e);
  });
});

test("owner safety net: owner gets in with no Staff tab, an empty tab, or an inactive row", () => {
  const code = setup([]);
  const viaNet = { ok: true, email: OWNER, role: "admin", via: "owner" };
  assert.deepEqual(plain(code.decideAccess_([], OWNER, OWNER, false)), viaNet);
  assert.deepEqual(plain(code.decideAccess_([], OWNER, OWNER, true)), viaNet);
  const inactive = [{ email: OWNER, role: "admin", active: "no" }];
  assert.deepEqual(plain(code.decideAccess_(inactive, OWNER, OWNER, true)), viaNet);
  // Nobody else gets in when the tab is missing.
  assert.match(code.decideAccess_([], "a@b.com", OWNER, false).error, /not been set up/);
});

// ---------------------------------------------------------------------------
// Whole requests through doPost and doGet
// ---------------------------------------------------------------------------
test("no token: refused with auth_required, Google not asked, nothing written", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  const answer = post(code, { action: "getDashboard" });
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "auth_required");
  assert.equal(code.tokenInfoCalls.length, 0);
  assert.equal(code.tabs["Audit Log"].rows.length, 1); // header only
});

test("fake token: refused with auth_required and no Audit Log row", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  const answer = post(code, { action: "getDashboard", id_token: "made-up" });
  assert.equal(answer.code, "auth_required");
  assert.equal(answer.total_active_patients, undefined); // no dashboard data leaked
  assert.equal(code.tabs["Audit Log"].rows.length, 1);
});

test("empty client ID on the server: everyone refused, even the owner", () => {
  const code = setup([], { config: { GOOGLE_CLIENT_ID: "" } });
  const answer = post(code, { action: "getDashboard", id_token: "token-for:" + OWNER });
  assert.equal(answer.code, "server_not_configured");
  assert.equal(code.tokenInfoCalls.length, 0);
});

test("real Google account not on the list: refused and logged as denied", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  const answer = post(code, { action: "getDashboard", id_token: "token-for:stranger@gmail.com" });
  assert.equal(answer.code, "not_allowed");
  assert.equal(answer.email, "stranger@gmail.com");
  assert.equal(answer.overdue_patients, undefined);

  const audit = code.tabs["Audit Log"].rows;
  assert.equal(audit.length, 2);
  assert.equal(audit[1][1], "'stranger@gmail.com");
  assert.equal(audit[1][2], "'denied");
  assert.match(audit[1][5], /getDashboard refused/);
});

test("active staff member: gets the dashboard and who they are signed in as", () => {
  const code = setup([staffRow("Nurse@Clinic.org", "staff", "yes")]);
  const answer = post(code, { action: "getDashboard", id_token: "token-for:nurse@clinic.org" });
  assert.equal(answer.ok, true);
  assert.equal(answer.signed_in_as, "nurse@clinic.org");
  assert.equal(answer.total_active_patients, 0);
});

test("dashboard load: writes one view_dashboard row naming who and how many, not the details", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  code.tabs.Patients.rows.push(
    ["p1", "Alice Adams", "0820000001", "active", OWNER],
    ["p2", "Bongi Dube", "0820000002", "active", OWNER],
    ["p3", "Cebo Zulu", "0820000003", "inactive", OWNER]
  );
  const answer = post(code, { action: "getDashboard", id_token: "token-for:nurse@clinic.org" });
  assert.equal(answer.ok, true);

  const audit = code.tabs["Audit Log"].rows;
  assert.equal(audit.length, 2, "header plus exactly one new row");
  const [timestamp, email, action, patientId, tabs, details] = audit[1];
  // Stored as a real date-time cell (see appendByHeaders_), at "now".
  assert.equal(new Date(timestamp).getTime(), NOW.getTime());
  assert.equal(email, "'nurse@clinic.org");
  assert.equal(action, "'view_dashboard");
  assert.equal(patientId, ""); // one load covers many patients
  assert.equal(tabs, "'Patients, Followups");
  assert.equal(
    details,
    "'getDashboard (Demo Clinic): loaded the dashboard with 2 active patients listed"
  );
  // Only the fact of the read: no name or phone number in the log.
  assert.doesNotMatch(audit[1].join(" "), /Alice|Bongi|082/);
});

test("dashboard load: every request is logged, a reload and the refresh after a call included", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  const body = { action: "getDashboard", id_token: "token-for:nurse@clinic.org" };
  post(code, body);
  post(code, body);
  post(code, Object.assign({ skip_audit: true }, body)); // the page can't switch the log off
  const actions = code.tabs["Audit Log"].rows.slice(1).map((row) => row[2]);
  assert.deepEqual(actions, ["'view_dashboard", "'view_dashboard", "'view_dashboard"]);
});

test("dashboard load: if the Audit Log can't be written, no patient data is sent", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  code.tabs.Patients.rows.push(["p1", "Alice Adams", "0820000001", "active", OWNER]);
  delete code.tabs["Audit Log"]; // the tab was renamed or deleted
  const answer = post(code, { action: "getDashboard", id_token: "token-for:nurse@clinic.org" });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /Audit Log/);
  assert.equal(answer.all_active_patients, undefined);
  assert.equal(answer.total_active_patients, undefined);
});

test("dashboard load: running testGetDashboardData in the editor writes nothing", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  code.testGetDashboardData();
  assert.equal(code.tabs["Audit Log"].rows.length, 1);
});

test("active staff member: adding a patient records them, not the owner", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  const answer = post(code, {
    action: "addPatient",
    id_token: "token-for:nurse@clinic.org",
    patient: { full_name: "TEST Person", primary_phone: "0820000000", created_by: "faked" },
  });
  assert.equal(answer.ok, true);
  const patientRow = code.tabs.Patients.rows[1];
  assert.equal(patientRow[4], "'nurse@clinic.org"); // created_by, the fake value was dropped
  const auditRow = code.tabs["Audit Log"].rows[1];
  assert.equal(auditRow[1], "'nurse@clinic.org");
  assert.equal(auditRow[2], "'create_patient");
});

test("unknown action or bad JSON: bad_request, nothing written", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  const unknown = post(code, {
    action: "deleteEverything",
    id_token: "token-for:nurse@clinic.org",
  });
  assert.equal(unknown.code, "bad_request");
  const notJson = JSON.parse(code.doPost({ postData: { contents: "{not json" } }).getContent());
  assert.equal(notJson.code, "bad_request");
  assert.equal(code.tabs.Patients.rows.length, 1);
});

test("opening the URL in a browser (doGet) shows no data", () => {
  const code = setup([]);
  const answer = JSON.parse(code.doGet().getContent());
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "use_post");
  assert.equal(answer.total_active_patients, undefined);
});

// ---------------------------------------------------------------------------
// setupStaffTab: the lock-out safety step
// ---------------------------------------------------------------------------
test("setup: creates the Staff tab with headers and the owner as active admin", () => {
  const code = setup(null); // no Staff tab yet
  const result = plain(code.setupStaffTab());
  assert.equal(result.ok, true);
  assert.equal(result.created_tab, true);
  assert.equal(result.added_owner_row, true);

  const tab = code.tabs.Staff;
  assert.deepEqual(tab.rows[0], STAFF_HEADERS);
  assert.equal(tab.frozenRows, 1);
  assert.equal(tab.format.fontWeight, "bold");
  const row = tab.rows[1];
  assert.deepEqual(row.slice(0, 4), ["'" + OWNER, "'Babalwa Bam", "'admin", "'yes"]);
  assert.equal(row[5], "'owner@example.com"); // added_by: who ran it in the editor
});

test("setup: running it twice does not add the owner twice", () => {
  const code = setup(null);
  code.setupStaffTab();
  const second = plain(code.setupStaffTab());
  assert.equal(second.created_tab, false);
  assert.equal(second.added_owner_row, false);
  assert.equal(code.tabs.Staff.rows.length, 2);
});

test("setup: an existing tab keeps its rows and gains the owner", () => {
  const code = setup([staffRow("nurse@clinic.org", "staff", "yes")]);
  const result = plain(code.setupStaffTab());
  assert.equal(result.created_tab, false);
  assert.equal(result.added_owner_row, true);
  assert.equal(code.tabs.Staff.rows.length, 3);
  assert.equal(code.tabs.Staff.rows[1][0], "nurse@clinic.org");
});

test("setup: a Staff tab with a wrong header row is reported, not written to", () => {
  const code = setup([]);
  code.tabs.Staff.rows.splice(0, 1, ["mail", "name"]);
  const result = plain(code.setupStaffTab());
  assert.equal(result.ok, false);
  assert.match(result.error, /email, full_name, role, active, added_at, added_by/);
  assert.equal(code.tabs.Staff.rows.length, 1);
});

test("testStaffAccess: reports the owner allowed through their Staff row", () => {
  const code = setup(null);
  code.setupStaffTab();
  const result = plain(code.testStaffAccess());
  assert.equal(result.ok, true);
  assert.equal(result.via, "staff_tab");
  assert.equal(result.client_id_set, true);
});
