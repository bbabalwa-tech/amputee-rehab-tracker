/**
 * Offline tests for the Session 13 amputation split in backend/Code.gs: the
 * one-off migration (migratePatientAmputationFields) and the three new
 * fields in addPatient and updatePatient.
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCode } = require("./load-code");

const NOW = new Date("2026-12-20T10:00:00+02:00");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const CLIENT_ID = "test-client.apps.googleusercontent.com";
const NURSE = "nurse@clinic.org";

// The Patients tab before the migration (the live Sheet's 24 columns, cut
// down to the ones these tests need, in the same order around the old column).
const OLD_HEADERS = ["patient_id", "full_name", "amputation_date", "amputation_level", "status"];
// The same tab after the migration.
const NEW_HEADERS = [
  "patient_id",
  "full_name",
  "primary_phone",
  "amputation_date",
  "amputation_level_legacy",
  "amputation_side",
  "amputation_level",
  "second_side_level",
  "status",
  "created_at",
  "updated_at",
  "created_by",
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

/** Code.gs with a Patients tab holding these rows (after the header). */
function setup(headers, patientRows) {
  return loadCode({
    now: NOW,
    config: { GOOGLE_CLIENT_ID: CLIENT_ID },
    tokenInfo: fakeGoogle,
    tabs: {
      Patients: [headers.slice()].concat(patientRows.map((r) => r.slice())),
      "Audit Log": [AUDIT_HEADERS],
      Staff: [STAFF_HEADERS, [NURSE, "Nurse", "staff", "yes", "", ""]],
    },
  });
}

/** One row of the old tab: id, name, amputation date, the old level, status. */
function oldRow(id, level) {
  return [id, "DEMO " + id, "", level, "active"];
}

/** One row of the new tab, with the three new fields. */
function newRow(id, side, level, second) {
  return [
    id,
    "'DEMO " + id,
    "'0821234567",
    "",
    "bilateral",
    side,
    level,
    second,
    "active",
    "",
    "",
    "",
  ];
}

/** A value made inside Code.gs's sandbox, as an ordinary Node value, so deepEqual can compare it. */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Sends a request through doPost as the nurse and returns the parsed answer. */
function post(code, body) {
  const request = Object.assign({ id_token: "token-for:" + NURSE }, body);
  return JSON.parse(code.doPost({ postData: { contents: JSON.stringify(request) } }).getContent());
}

/** The Patients rows as objects, keyed by the header row as it is now. */
function patients(code) {
  const [headers, ...rows] = code.tabs.Patients.rows;
  return rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]])));
}

/** The three new fields of one patient, as [side, level, second side]. */
function split(code, id) {
  const p = patients(code).find((row) => row.patient_id === id);
  return [p.amputation_side, p.amputation_level, p.second_side_level];
}

/** The Audit Log rows after the header, with the apostrophe that keeps text as text removed. */
function auditRows(code) {
  return code.tabs["Audit Log"].rows
    .slice(1)
    .map((row) =>
      Object.fromEntries(
        AUDIT_HEADERS.map((h, i) => [
          h,
          typeof row[i] === "string" ? row[i].replace(/^'/, "") : row[i],
        ])
      )
    );
}

// ---------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------

test("amputation 1. the migration keeps the old column, adds three dropdown columns after it and maps common values", () => {
  const code = setup(OLD_HEADERS, [
    oldRow("p1", "transtibial"),
    oldRow("p2", "transfemoral"),
    oldRow("p3", "bilateral"),
    oldRow("p4", "Left below knee"),
    oldRow("p5", "R transfemoral, L transtibial"),
    oldRow("p6", "bilateral transtibial"),
    oldRow("p7", "other"),
    oldRow("p8", "Right Syme's"),
  ]);
  const result = code.runAmputationMigration_(
    code.SpreadsheetApp.openById(),
    "owner@example.com",
    NOW.toISOString()
  );
  assert.equal(result.ok, true, result.error);
  assert.equal(result.renamed_legacy_column, true);
  assert.equal(result.split, 8);

  // The old column is renamed, not deleted, and its values are untouched.
  // The three new columns sit right after it.
  assert.deepEqual(code.tabs.Patients.rows[0], [
    "patient_id",
    "full_name",
    "amputation_date",
    "amputation_level_legacy",
    "amputation_side",
    "amputation_level",
    "second_side_level",
    "status",
  ]);
  assert.equal(patients(code)[0].amputation_level_legacy, "transtibial");
  assert.equal(patients(code)[0].status, "active");

  assert.deepEqual(split(code, "p1"), ["Not recorded", "Transtibial (below knee)", ""]);
  assert.deepEqual(split(code, "p2"), ["Not recorded", "Transfemoral (above knee)", ""]);
  assert.deepEqual(split(code, "p3"), ["Bilateral", "Not recorded", "Not recorded"]);
  assert.deepEqual(split(code, "p4"), ["Left", "Transtibial (below knee)", ""]);
  // Bilateral: amputation_level is the right side, second_side_level the left.
  assert.deepEqual(split(code, "p5"), [
    "Bilateral",
    "Transfemoral (above knee)",
    "Transtibial (below knee)",
  ]);
  assert.deepEqual(split(code, "p6"), [
    "Bilateral",
    "Transtibial (below knee)",
    "Transtibial (below knee)",
  ]);
  assert.deepEqual(split(code, "p7"), ["Not recorded", "Other", ""]);
  assert.deepEqual(split(code, "p8"), ["Right", "Syme's / Ankle disarticulation", ""]);

  // Every new column has a dropdown that rejects anything else.
  const validation = code.tabs.Patients.validation;
  assert.equal(validation[5].kind, "list");
  assert.deepEqual(plain(validation[5].values), ["Left", "Right", "Bilateral", "Not recorded"]);
  assert.equal(validation[5].allowInvalid, false);
  assert.equal(validation[6].values.length, 11);
  assert.deepEqual(validation[7].values, validation[6].values);

  // One Audit Log row for the run, with counts and no names or values.
  const audit = auditRows(code);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "migrate_patients");
  assert.match(audit[0].details, /for 8 patients; 4 patients with Not recorded to check$/);
  assert.doesNotMatch(audit[0].details, /DEMO p\d|transtibial|p1/i);
});

test("amputation 2. values the migration cannot read become Not recorded and are listed for a nurse to check", () => {
  const code = setup(OLD_HEADERS, [
    oldRow("p1", "upper limb"),
    oldRow("p2", ""),
    oldRow("p3", "stump, see notes"),
    oldRow("p4", "Left transtibial"),
  ]);
  const result = code.runAmputationMigration_(
    code.SpreadsheetApp.openById(),
    "owner@example.com",
    NOW.toISOString()
  );
  assert.equal(result.ok, true, result.error);
  ["p1", "p2", "p3"].forEach((id) => {
    assert.deepEqual(split(code, id), ["Not recorded", "Not recorded", ""], id);
  });
  assert.deepEqual(split(code, "p4"), ["Left", "Transtibial (below knee)", ""]);
  assert.deepEqual(plain(result.needs_review), ["p1", "p2", "p3"]);
  // The old values are kept for the record, even the ones it could not read.
  assert.equal(patients(code)[2].amputation_level_legacy, "stump, see notes");
});

test("amputation 3. running the migration a second time changes nothing, and never overwrites a nurse's fix", () => {
  const code = setup(OLD_HEADERS, [oldRow("p1", "transtibial"), oldRow("p2", "bilateral")]);
  const spreadsheet = code.SpreadsheetApp.openById();
  code.runAmputationMigration_(spreadsheet, "owner@example.com", NOW.toISOString());
  // A nurse fixes p1's side on the patient page between the two runs.
  const sideColumn = code.tabs.Patients.rows[0].indexOf("amputation_side");
  code.tabs.Patients.rows[1][sideColumn] = "Right";
  const afterFirst = JSON.stringify(code.tabs.Patients.rows);

  const second = code.runAmputationMigration_(spreadsheet, "owner@example.com", NOW.toISOString());
  assert.equal(second.ok, true, second.error);
  assert.equal(second.renamed_legacy_column, false);
  assert.deepEqual(plain(second.added_columns), []);
  assert.equal(second.split, 0);
  assert.equal(second.already_done, 2);
  assert.equal(JSON.stringify(code.tabs.Patients.rows), afterFirst);
  assert.deepEqual(split(code, "p1"), ["Right", "Transtibial (below knee)", ""]);
  assert.equal(code.tabs.Patients.rows[0].length, 8); // no second set of columns
});

// ---------------------------------------------------------------------------
// addPatient and updatePatient
// ---------------------------------------------------------------------------

test("amputation 4. addPatient saves the three new fields, and refuses a second side level for one side", () => {
  const code = setup(NEW_HEADERS, []);
  const answer = post(code, {
    action: "addPatient",
    patient: {
      full_name: "TEST Bilateral",
      primary_phone: "0820000001",
      amputation_side: "Bilateral",
      amputation_level: "Transfemoral (above knee)",
      second_side_level: "Transtibial (below knee)",
    },
  });
  assert.equal(answer.ok, true, answer.error);
  const saved = patients(code)[0];
  // Written as text (the apostrophe keeps Sheets from reading it as anything else).
  assert.equal(saved.amputation_side, "'Bilateral");
  assert.equal(saved.amputation_level, "'Transfemoral (above knee)");
  assert.equal(saved.second_side_level, "'Transtibial (below knee)");

  const oneSide = post(code, {
    action: "addPatient",
    patient: {
      full_name: "TEST Left",
      primary_phone: "0820000002",
      amputation_side: "Left",
      second_side_level: "Transtibial (below knee)",
    },
  });
  assert.equal(oneSide.ok, false);
  assert.match(
    oneSide.error,
    /^second_side_level is only for a patient whose amputation_side is "Bilateral"/
  );
  assert.equal(patients(code).length, 1);
});

test("amputation 5. updatePatient refuses the old single amputation_level value and the old column", () => {
  const code = setup(NEW_HEADERS, [newRow("p1", "Left", "Transtibial (below knee)", "")]);
  const before = JSON.stringify(code.tabs.Patients.rows);

  const legacyValue = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { amputation_level: "transtibial" },
  });
  assert.equal(legacyValue.ok, false);
  assert.match(
    legacyValue.error,
    /^amputation_level no longer takes the old single value "transtibial"/
  );
  assert.match(legacyValue.error, /Send amputation_side \(Left, Right, Bilateral, Not recorded\)/);

  const legacyColumn = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { amputation_level_legacy: "transfemoral" },
  });
  assert.equal(legacyColumn.ok, false);
  assert.match(legacyColumn.error, /^amputation_level_legacy keeps the amputation level as it was/);

  const wrongCase = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { amputation_side: "left" },
  });
  assert.equal(wrongCase.ok, false);
  assert.match(
    wrongCase.error,
    /^amputation_side must be one of: Left; Right; Bilateral; Not recorded\.$/
  );

  assert.equal(JSON.stringify(code.tabs.Patients.rows), before);
  assert.equal(auditRows(code).length, 0);
});

test("amputation 6. changing the side away from Bilateral clears the second side, and the Audit Log names both fields", () => {
  const code = setup(NEW_HEADERS, [
    newRow("p1", "Bilateral", "Transfemoral (above knee)", "Transtibial (below knee)"),
  ]);
  const answer = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { amputation_side: "Right" },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.changed_fields, ["amputation_side", "second_side_level"]);
  assert.equal(answer.patient.second_side_level, "");
  assert.equal(answer.patient.amputation_level, "Transfemoral (above knee)");

  const audit = auditRows(code);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "update_patient");
  assert.match(audit[0].details, /changed amputation_side, second_side_level$/);

  // While the side is Bilateral, a second side level saves on its own.
  const back = post(code, {
    action: "updatePatient",
    patient_id: "p1",
    changes: { amputation_side: "Bilateral", second_side_level: "Hip disarticulation" },
  });
  assert.equal(back.ok, true, back.error);
  assert.equal(back.patient.second_side_level, "Hip disarticulation");
  assert.match(auditRows(code)[1].details, /changed amputation_side, second_side_level$/);
});
