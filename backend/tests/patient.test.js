/**
 * Offline tests for getPatient and updatePatient in backend/Code.gs: the two
 * actions behind the patient record page (patient.html).
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCode, sheetDateCell } = require("./load-code");

const NOW = new Date("2026-12-18T10:00:00+02:00");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const CLIENT_ID = "test-client.apps.googleusercontent.com";
const NURSE = "nurse@clinic.org";
const TABLE_ID = "1391324416";

// The Patients tab's 24 columns, in the live Sheet's order.
const PATIENT_HEADERS = [
  "patient_id",
  "full_name",
  "date_of_birth",
  "gender",
  "primary_phone",
  "alternate_phone",
  "next_of_kin_name",
  "next_of_kin_phone",
  "physical_address",
  "nearest_clinic",
  "distance_to_clinic_km",
  "amputation_date",
  "amputation_level",
  "amputation_cause",
  "assessment_date",
  "fitting_date",
  "consent_signed",
  "consent_signed_date",
  "consent_document_link",
  "status",
  "assigned_practitioner",
  "created_at",
  "updated_at",
  "created_by",
];
// The Followups tab's 15 columns, in the live Sheet's order.
const FOLLOWUP_HEADERS = [
  "followup_id",
  "patient_id",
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
  "completed_by",
  "completed_at",
];
const AUDIT_HEADERS = [
  "timestamp",
  "user_email",
  "action",
  "patient_id",
  "tab_affected",
  "details",
];
const STAFF_HEADERS = ["email", "full_name", "role", "active", "added_at", "added_by"];

/** One fake patient row, as the live Sheet holds it after Session 8. */
function patientRow(id, name) {
  return [
    id,
    "'" + name,
    sheetDateCell("1961-04-02"),
    "female",
    "'0821234567",
    "'0117654321",
    "'DEMO Sipho Next",
    "'0839876543",
    "'12 Demo Street, Soweto",
    "'Demo Clinic",
    14.5,
    sheetDateCell("2026-09-01"),
    "transtibial",
    "diabetes",
    sheetDateCell("2026-10-01"),
    sheetDateCell("2026-11-04"),
    "yes",
    sheetDateCell("2026-09-03"),
    "",
    "active",
    "'Dr Demo",
    new Date("2026-09-03T08:15:00Z"),
    new Date("2026-11-04T09:00:00Z"),
    "admin@clinic.org",
  ];
}

/** One fake follow-up row. */
function followupRow(id, patientId, scheduled, attempted, result) {
  const row = FOLLOWUP_HEADERS.map(() => "");
  row[0] = id;
  row[1] = patientId;
  row[2] = sheetDateCell(scheduled);
  row[3] = "week_2";
  if (attempted) {
    row[4] = sheetDateCell(attempted);
    row[5] = result;
    row[6] = "phone";
  }
  return row;
}

/** Pretend Google: "token-for:<email>" is a valid token for that email. */
function fakeGoogle(token) {
  const prefix = "token-for:";
  if (token.indexOf(prefix) !== 0) return { code: 400, body: '{"error":"invalid_token"}' };
  const claims = {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    email: token.slice(prefix.length),
    email_verified: "true",
    exp: String(NOW_SECONDS + 3000),
  };
  return { code: 200, body: JSON.stringify(claims) };
}

/**
 * Loads Code.gs with two fake patients (p1 and p2), follow-ups for both, and
 * one nurse on the Staff tab. Followups is a Table, like the live Sheet.
 */
function setup() {
  return loadCode({
    now: NOW,
    config: { GOOGLE_CLIENT_ID: CLIENT_ID },
    tokenInfo: fakeGoogle,
    tables: {
      Followups: {
        tableId: TABLE_ID,
        columnNames: FOLLOWUP_HEADERS,
        columnTypes: { scheduled_date: "DATE" },
      },
    },
    tabs: {
      Patients: [
        PATIENT_HEADERS,
        patientRow("p1", "DEMO Thandi Mokoena"),
        patientRow("p2", "DEMO Lerato Dlamini"),
      ],
      Followups: [
        FOLLOWUP_HEADERS,
        followupRow("f-old", "p1", "2026-09-15", "2026-09-15", "yes"),
        followupRow("f-other", "p2", "2026-12-01", "", ""),
        followupRow("f-new", "p1", "2026-12-04", "", ""),
        followupRow("f-mid", "p1", "2026-11-04", "2026-11-05", "no"),
        followupRow("f-mid-retry", "p1", "2026-11-04", "2026-11-06", "yes"),
      ],
      "Audit Log": [AUDIT_HEADERS],
      Staff: [STAFF_HEADERS, [NURSE, "Nurse", "staff", "yes", "", ""]],
    },
  });
}

/** Sends a request through doPost as the nurse and returns the parsed answer. */
function post(code, body, email) {
  const request = Object.assign({ id_token: "token-for:" + (email || NURSE) }, body);
  const output = code.doPost({ postData: { contents: JSON.stringify(request) } });
  return JSON.parse(output.getContent());
}

/** One Patients row as an object, read as Apps Script would read it. */
function patientCells(code, rowNumber) {
  const row = code.tabs.Patients.getRange(rowNumber, 1, 1, PATIENT_HEADERS.length).getValues()[0];
  const record = {};
  PATIENT_HEADERS.forEach((h, i) => {
    record[h] = row[i];
  });
  return record;
}

/** The Audit Log rows after the header, as objects. */
function auditRows(code) {
  return code.tabs["Audit Log"].rows.slice(1).map((row) => {
    const record = {};
    AUDIT_HEADERS.forEach((h, i) => {
      record[h] = typeof row[i] === "string" ? row[i].replace(/^'/, "") : row[i];
    });
    return record;
  });
}

// ---------------------------------------------------------------------------
// getPatient
// ---------------------------------------------------------------------------

test("patient 1. getPatient returns the right patient with all 24 fields filled in", () => {
  const code = setup();
  const answer = post(code, { action: "getPatient", patient_id: "p1" });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.signed_in_as, NURSE);
  const p = answer.patient;
  PATIENT_HEADERS.forEach((h) => assert.ok(h in p, "missing column " + h));
  assert.equal(p.patient_id, "p1");
  assert.equal(p.full_name, "DEMO Thandi Mokoena");
  // Calendar days come back as the day the Sheet shows, not a day early.
  assert.equal(p.date_of_birth, "1961-04-02");
  assert.equal(p.fitting_date, "2026-11-04");
  // Moments in time come back as UTC timestamps.
  assert.equal(p.created_at, "2026-09-03T08:15:00.000Z");
  // Phone numbers keep their leading 0 and lose the Sheet's text apostrophe.
  assert.equal(p.primary_phone, "0821234567");
  assert.equal(p.next_of_kin_phone, "0839876543");
  assert.equal(p.distance_to_clinic_km, 14.5);
  assert.equal(p.status, "active");
});

test("patient 2. follow-ups come newest scheduled date first, and only this patient's", () => {
  const code = setup();
  const answer = post(code, { action: "getPatient", patient_id: "p1" });
  const ids = answer.patient.followups.map((f) => f.followup_id);
  // Same scheduled date: the later call (f-mid-retry) comes first.
  assert.deepEqual(ids, ["f-new", "f-mid-retry", "f-mid", "f-old"]);
  assert.equal(answer.patient.followups[0].scheduled_date, "2026-12-04");
  assert.equal(answer.patient.followups[1].contact_attempted_date, "2026-11-06");
  // p2's follow-up does not bleed in, and p2 sees only its own.
  assert.ok(ids.indexOf("f-other") === -1);
  const other = post(code, { action: "getPatient", patient_id: "p2" });
  assert.deepEqual(
    other.patient.followups.map((f) => f.followup_id),
    ["f-other"]
  );
});

test("patient 3. getPatient refuses a missing patient_id with a clear error", () => {
  const code = setup();
  const answer = post(code, { action: "getPatient" });
  assert.equal(answer.ok, false);
  assert.equal(answer.error, "patient_id is required.");
  assert.equal(auditRows(code).length, 0);
});

test("patient 4. getPatient refuses a patient_id that does not exist", () => {
  const code = setup();
  const answer = post(code, { action: "getPatient", patient_id: "no-such-id" });
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "not_found");
  assert.equal(
    answer.error,
    "No patient with patient_id no-such-id was found on the Patients tab."
  );
});

test("patient 5. opening a record writes a view_patient row with no health details", () => {
  const code = setup();
  post(code, { action: "getPatient", patient_id: "p1" });
  const rows = auditRows(code);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].action, "view_patient");
  assert.equal(rows[0].user_email, NURSE);
  assert.equal(rows[0].patient_id, "p1");
  assert.equal(rows[0].tab_affected, "Patients, Followups");
  assert.match(rows[0].details, /4 follow-ups/);
  assert.doesNotMatch(rows[0].details, /Thandi|diabetes|0821234567/);
});

test("patient 6. someone not on the Staff tab gets no patient data", () => {
  const code = setup();
  const answer = post(code, { action: "getPatient", patient_id: "p1" }, "stranger@example.com");
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "not_allowed");
  assert.equal(answer.patient, undefined);
  // The refusal is logged, as for every other action.
  const rows = auditRows(code);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_email, "stranger@example.com");
  assert.notEqual(rows[0].action, "view_patient");
});

// ---------------------------------------------------------------------------
// updatePatient
// ---------------------------------------------------------------------------

test("patient 7. happy path: changing full_name writes the row, updated_at and the log", () => {
  const code = setup();
  const answer = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { full_name: "  DEMO Thandi M. Mokoena  " },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.changed_fields, ["full_name"]);
  assert.equal(answer.patient.full_name, "DEMO Thandi M. Mokoena");

  const row = patientCells(code, 2);
  assert.equal(row.full_name, "'DEMO Thandi M. Mokoena");
  assert.equal(row.updated_at.toISOString(), NOW.toISOString());
  assert.equal(code.tabs.Patients.numberFormats["2,23"], "dd/mm/yyyy hh:mm:ss");
  // The other patient is untouched.
  assert.equal(patientCells(code, 3).full_name, "'DEMO Lerato Dlamini");

  const log = auditRows(code);
  assert.equal(log.length, 1);
  assert.equal(log[0].action, "update_patient");
  assert.equal(log[0].patient_id, "p1");
  assert.equal(log[0].tab_affected, "Patients");
  assert.equal(log[0].user_email, NURSE);
  assert.match(log[0].details, /changed full_name$/);
  // Field names only: the new value is not copied into the log.
  assert.doesNotMatch(log[0].details, /Thandi/);
  assert.doesNotThrow(() => code.endExecution());
});

test("patient 8. fields the server fills in cannot be changed", () => {
  const code = setup();
  const before = JSON.stringify(code.tabs.Patients.rows);
  ["patient_id", "created_at", "created_by", "updated_at"].forEach((field) => {
    const changes = { full_name: "DEMO New" };
    changes[field] = "something";
    const answer = post(code, { action: "updatePatient", patient_id: "p1", changes: changes });
    assert.equal(answer.ok, false);
    assert.equal(
      answer.error,
      "These fields are filled in by the server and cannot be changed: " + field + "."
    );
  });
  assert.equal(JSON.stringify(code.tabs.Patients.rows), before);
  assert.equal(auditRows(code).length, 0);
});

test("patient 9. an invalid status, date or distance is refused and nothing is written", () => {
  const code = setup();
  const before = JSON.stringify(code.tabs.Patients.rows);
  const cases = [
    [
      { status: "discharged" },
      "status must be one of: active, inactive, deceased, lost_to_follow_up.",
    ],
    [
      { fitting_date: "04/11/2026" },
      "fitting_date must be a date written as YYYY-MM-DD, for example 2026-12-18.",
    ],
    [
      { date_of_birth: "2026-02-30" },
      "date_of_birth must be a date written as YYYY-MM-DD, for example 2026-12-18.",
    ],
    [
      { amputation_level: "knee" },
      /^amputation_level must be one of: Transfemoral \(above knee\);/,
    ],
    [
      { distance_to_clinic_km: "-3" },
      /^distance_to_clinic_km must be a number of kilometres above 0/,
    ],
    [{ favourite_colour: "blue" }, "Not a column on the Patients tab: favourite_colour."],
    [{ full_name: "  " }, "These fields cannot be left empty: full_name."],
    [{ primary_phone: ["0821234567"] }, "primary_phone must be text or a number."],
  ];
  cases.forEach(([changes, expected]) => {
    const answer = post(code, { action: "updatePatient", patient_id: "p1", changes: changes });
    assert.equal(answer.ok, false, JSON.stringify(changes));
    if (expected instanceof RegExp) assert.match(answer.error, expected);
    else assert.equal(answer.error, expected);
  });
  assert.equal(JSON.stringify(code.tabs.Patients.rows), before);
  assert.equal(auditRows(code).length, 0);
});

test("patient 10. a valid status change and dropdown case are accepted", () => {
  const code = setup();
  const answer = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { status: "Lost_To_Follow_Up", gender: "Prefer not to say" },
  });
  assert.equal(answer.ok, true, answer.error);
  const row = patientCells(code, 2);
  assert.equal(row.status, "'lost_to_follow_up");
  assert.equal(row.gender, "'prefer not to say");
  assert.match(auditRows(code)[0].details, /changed status, gender$/);
});

test("patient 11. dates are saved as real dates shown dd/mm/yyyy; phones keep their 0", () => {
  const code = setup();
  const answer = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { fitting_date: "2026-12-10", next_of_kin_phone: "0712223333" },
  });
  assert.equal(answer.ok, true, answer.error);
  const row = patientCells(code, 2);
  assert.equal(row.fitting_date.toISOString(), sheetDateCell("2026-12-10").toISOString());
  assert.equal(code.tabs.Patients.numberFormats["2,16"], "dd/mm/yyyy");
  assert.equal(row.next_of_kin_phone, "'0712223333");
  assert.equal(answer.patient.fitting_date, "2026-12-10");
  assert.equal(answer.patient.next_of_kin_phone, "0712223333");
});

test("patient 12. a save that changes nothing writes nothing and logs nothing", () => {
  const code = setup();
  const before = JSON.stringify(code.tabs.Patients.rows);
  const answer = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { full_name: "DEMO Thandi Mokoena", fitting_date: "2026-11-04" },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.changed_fields, []);
  assert.equal(JSON.stringify(code.tabs.Patients.rows), before);
  assert.equal(auditRows(code).length, 0);
});

test("patient 13. only the changed cells are written, so another edit is not undone", () => {
  const code = setup();
  // Someone else changes the address in the Sheet after this page loaded.
  code.tabs.Patients.rows[1][8] = "'99 Other Road";
  post(code, { action: "updatePatient", patient_id: "p1", changes: { full_name: "DEMO Changed" } });
  assert.equal(code.tabs.Patients.rows[1][8], "'99 Other Road");
  assert.equal(code.tabs.Patients.rows[1][1], "'DEMO Changed");
});

test("patient 14. updatePatient refuses a missing or unknown patient and empty changes", () => {
  const code = setup();
  const missing = post(code, { action: "updatePatient", changes: { full_name: "x" } });
  assert.equal(missing.error, "patient_id is required.");
  const unknown = post(code, {
    action: "updatePatient",
    patient_id: "nobody",
    changes: { full_name: "x" },
  });
  assert.equal(unknown.code, "not_found");
  const empty = post(code, { action: "updatePatient", patient_id: "p1", changes: {} });
  assert.equal(empty.error, "changes is empty: send at least one field to change.");
  const notObject = post(code, { action: "updatePatient", patient_id: "p1", changes: "x" });
  assert.equal(notObject.error, "changes must be an object of column names and new values.");
  assert.equal(auditRows(code).length, 0);
});

test("patient 15. emptying an optional field clears the cell", () => {
  const code = setup();
  const answer = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { alternate_phone: "", fitting_date: "" },
  });
  assert.equal(answer.ok, true, answer.error);
  const row = patientCells(code, 2);
  assert.equal(row.alternate_phone, "");
  assert.equal(row.fitting_date, "");
  assert.deepEqual(answer.changed_fields, ["alternate_phone", "fitting_date"]);
});

test("patient 16. addPatient now checks dropdowns and dates the same way", () => {
  const code = setup();
  const bad = post(code, {
    action: "addPatient",
    patient: { full_name: "DEMO New", primary_phone: "0820000099", status: "gone" },
  });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /^status must be one of/);
  const good = post(code, {
    action: "addPatient",
    patient: {
      full_name: "DEMO New",
      primary_phone: "0820000099",
      status: "Active",
      fitting_date: "2026-12-01",
    },
  });
  assert.equal(good.ok, true, good.error);
  assert.equal(code.tabs.Patients.rows.length, 4);
});

test("patient 17. getPatient sends created_by and completed_by with the @ and every other character", () => {
  // addPatient and addFollowup store emails with a leading apostrophe (the
  // Sheet's "keep as text" mark). Only that mark may be removed on the way out.
  const email = "nurse.a+clinic@demo-clinic.org.za";
  const code = setup();
  code.tabs.Patients.rows[1][PATIENT_HEADERS.indexOf("created_by")] = "'" + email;
  const fOld = code.tabs.Followups.rows.findIndex((row) => row[0] === "f-old");
  code.tabs.Followups.rows[fOld][FOLLOWUP_HEADERS.indexOf("completed_by")] = "'" + email;

  const answer = post(code, { action: "getPatient", patient_id: "p1" });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.patient.created_by, email);
  const old = answer.patient.followups.find((f) => f.followup_id === "f-old");
  assert.equal(old.completed_by, email);
  // The Audit Log row for this read names the reader in full too.
  assert.equal(auditRows(code).pop().user_email, NURSE);
});
