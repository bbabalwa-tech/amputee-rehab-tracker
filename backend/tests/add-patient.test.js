/**
 * Offline tests for addPatient in backend/Code.gs, as the Add patient page
 * (new-patient.html, Session 14.5) calls it: only the fields the coordinator
 * filled in are sent, the server fills in the rest.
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

// The Patients tab's 27 columns, in the live Sheet's order (checked 20 Dec 2026).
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
  "amputation_level_legacy",
  "amputation_side",
  "amputation_level",
  "second_side_level",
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

/** Code.gs with an empty Patients tab and the nurse on the Staff tab. */
function setup() {
  return loadCode({
    now: NOW,
    config: { GOOGLE_CLIENT_ID: CLIENT_ID },
    tokenInfo: fakeGoogle,
    tabs: {
      Patients: [PATIENT_HEADERS.slice()],
      "Audit Log": [AUDIT_HEADERS],
      Staff: [STAFF_HEADERS, [NURSE, "Nurse", "staff", "yes", "", ""]],
    },
  });
}

/** Sends addPatient through doPost as the nurse and returns the parsed answer. */
function addPatient(code, patient) {
  const request = { id_token: "token-for:" + NURSE, action: "addPatient", patient: patient };
  return JSON.parse(code.doPost({ postData: { contents: JSON.stringify(request) } }).getContent());
}

/** Rows after the header as objects, with the apostrophe that keeps text as text removed. */
function rowsOf(code, tab) {
  const [headers, ...rows] = code.tabs[tab].rows;
  return rows.map((row) =>
    Object.fromEntries(
      headers.map((h, i) => {
        const value = row[i];
        return [h, typeof value === "string" ? value.replace(/^'/, "") : value];
      })
    )
  );
}

test("add patient 1. only name and phone: saved active, with id, dates and author filled in", () => {
  const code = setup();
  const answer = addPatient(code, { full_name: "TEST Only Required", primary_phone: "0821234567" });
  assert.equal(answer.ok, true, answer.error);
  assert.ok(answer.patient_id, "the answer carries the new patient_id");

  const [saved] = rowsOf(code, "Patients");
  assert.equal(saved.patient_id, answer.patient_id);
  assert.equal(saved.full_name, "TEST Only Required");
  assert.equal(saved.primary_phone, "0821234567"); // leading 0 kept
  assert.equal(saved.status, "active");
  assert.equal(saved.created_by, NURSE);
  assert.ok(saved.created_at instanceof Date, "created_at is a real date cell");
  assert.ok(saved.updated_at instanceof Date, "updated_at is a real date cell");
  // Fields that were not sent stay empty.
  assert.equal(saved.alternate_phone, "");
  assert.equal(saved.amputation_side, "");
  assert.equal(saved.consent_signed, "");
});

test("add patient 2. the audit row is create_patient, in the nurse's name, with no patient details", () => {
  const code = setup();
  const answer = addPatient(code, { full_name: "TEST Audit", primary_phone: "0821234567" });
  assert.equal(answer.ok, true, answer.error);
  const audit = rowsOf(code, "Audit Log");
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "create_patient");
  assert.equal(audit[0].user_email, NURSE);
  assert.equal(audit[0].patient_id, answer.patient_id);
  assert.equal(audit[0].tab_affected, "Patients");
  assert.doesNotMatch(audit[0].details, /TEST Audit|0821234567/);
});

test("add patient 3. every field on the Add patient form is saved under its column", () => {
  const code = setup();
  const answer = addPatient(code, {
    full_name: "TEST Full Form",
    date_of_birth: "1960-03-14",
    gender: "female",
    primary_phone: "0821234567",
    alternate_phone: "0117654321",
    next_of_kin_name: "TEST Relative",
    next_of_kin_phone: "0839876543",
    physical_address: "12 Test Street\nGugulethu",
    nearest_clinic: "Test Clinic",
    distance_to_clinic_km: "12.5",
    assigned_practitioner: "TEST Practitioner",
    amputation_side: "Bilateral",
    amputation_level: "Transfemoral (above knee)",
    second_side_level: "Transtibial (below knee)",
    amputation_date: "2026-06-01",
    amputation_cause: "diabetes",
    assessment_date: "2026-09-01",
    fitting_date: "2026-11-01",
    consent_signed: "yes",
    consent_signed_date: "2026-08-15",
    consent_document_link: "Consent folder, file 0042",
  });
  assert.equal(answer.ok, true, answer.error);
  const [saved] = rowsOf(code, "Patients");
  assert.equal(saved.next_of_kin_name, "TEST Relative");
  assert.equal(saved.physical_address, "12 Test Street\nGugulethu");
  assert.equal(saved.distance_to_clinic_km, 12.5);
  assert.equal(saved.amputation_side, "Bilateral");
  assert.equal(saved.amputation_level, "Transfemoral (above knee)");
  assert.equal(saved.second_side_level, "Transtibial (below knee)");
  assert.equal(saved.consent_signed, "yes");
  assert.equal(saved.consent_document_link, "Consent folder, file 0042");
  assert.ok(saved.fitting_date instanceof Date, "fitting_date is a real date cell");
  assert.equal(saved.amputation_level_legacy, "", "the old column is never written");
});

test("add patient 4. a field that is not a Patients column is refused and nothing is written", () => {
  const code = setup();
  const answer = addPatient(code, {
    full_name: "TEST Typo",
    primary_phone: "0821234567",
    next_of_kin: "TEST Relative", // the column is next_of_kin_name
  });
  assert.equal(answer.ok, false);
  assert.equal(answer.error, "Not a column on the Patients tab: next_of_kin.");
  assert.equal(rowsOf(code, "Patients").length, 0);
  assert.equal(rowsOf(code, "Audit Log").length, 0);
});

test("add patient 5. a status the caller sends is kept; a wrong one is refused", () => {
  const code = setup();
  const kept = addPatient(code, {
    full_name: "TEST Inactive",
    primary_phone: "0821234567",
    status: "inactive",
  });
  assert.equal(kept.ok, true, kept.error);
  assert.equal(rowsOf(code, "Patients")[0].status, "inactive");

  const wrong = addPatient(code, {
    full_name: "TEST Wrong",
    primary_phone: "0821234567",
    status: "gone",
  });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /^status must be one of/);
  assert.equal(rowsOf(code, "Patients").length, 1);
});

test("add patient 6. server-filled fields sent by the caller are thrown away", () => {
  const code = setup();
  const answer = addPatient(code, {
    full_name: "TEST Faker",
    primary_phone: "0821234567",
    patient_id: "my-own-id",
    created_by: "someone@else.org",
    created_at: "2020-01-01",
  });
  assert.equal(answer.ok, true, answer.error);
  const [saved] = rowsOf(code, "Patients");
  assert.notEqual(saved.patient_id, "my-own-id");
  assert.equal(saved.created_by, NURSE);
  assert.equal(saved.created_at.toISOString(), NOW.toISOString());
});

test("add patient 7. a list or object as a value is refused; text is trimmed; empty text is left out", () => {
  const code = setup();
  const listValue = addPatient(code, {
    full_name: "TEST List",
    primary_phone: "0821234567",
    nearest_clinic: ["A", "B"],
  });
  assert.equal(listValue.ok, false);
  assert.equal(listValue.error, "nearest_clinic must be text or a number.");

  const tidy = addPatient(code, {
    full_name: "  TEST Spaces  ",
    primary_phone: " 0821234567 ",
    alternate_phone: "   ",
  });
  assert.equal(tidy.ok, true, tidy.error);
  const [saved] = rowsOf(code, "Patients");
  assert.equal(saved.full_name, "TEST Spaces");
  assert.equal(saved.primary_phone, "0821234567");
  assert.equal(saved.alternate_phone, "");
});

test("add patient 8. the old single amputation_level value is refused", () => {
  const code = setup();
  const answer = addPatient(code, {
    full_name: "TEST Old Shape",
    primary_phone: "0821234567",
    amputation_level: "transtibial",
  });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /^amputation_level no longer takes the old single value/);
  assert.equal(rowsOf(code, "Patients").length, 0);
});
