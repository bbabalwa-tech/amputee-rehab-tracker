/**
 * Offline tests for addFollowup and for how doPost routes the three actions
 * (getDashboard, addPatient, addFollowup) in backend/Code.gs.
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

const PATIENT_HEADERS = [
  "patient_id",
  "full_name",
  "primary_phone",
  "status",
  "assigned_practitioner",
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
  "notes",
  "completed_at",
  "completed_by",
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

/**
 * Loads Code.gs with one active patient "p1", one nurse on the Staff tab,
 * and Followups set up as a Table (like the live Sheet). extra can add
 * follow-up rows or change any loadCode option.
 */
function setup(extra) {
  const opts = Object.assign({ followupRows: [] }, extra || {});
  return loadCode(
    Object.assign(
      {
        now: NOW,
        config: { GOOGLE_CLIENT_ID: CLIENT_ID },
        tokenInfo: fakeGoogle,
        tables: { Followups: { tableId: TABLE_ID, columnNames: FOLLOWUP_HEADERS } },
        tabs: {
          Patients: [PATIENT_HEADERS, ["p1", "DEMO Alice", "0820000001", "active", "Dr A"]],
          Followups: [FOLLOWUP_HEADERS].concat(opts.followupRows),
          "Audit Log": [AUDIT_HEADERS],
          Staff: [STAFF_HEADERS, [NURSE, "Nurse", "staff", "yes", "", ""]],
        },
      },
      opts
    )
  );
}

/** Sends a request through doPost as the nurse and returns the parsed answer. */
function post(code, body) {
  const request = Object.assign({ id_token: "token-for:" + NURSE }, body);
  const output = code.doPost({ postData: { contents: JSON.stringify(request) } });
  return JSON.parse(output.getContent());
}

/** The Followups row as an object keyed by column name, read as Apps Script would. */
function followupRow(code, index) {
  const row = code.tabs.Followups.getRange(index + 1, 1, 1, FOLLOWUP_HEADERS.length).getValues()[0];
  const record = {};
  FOLLOWUP_HEADERS.forEach((h, i) => {
    record[h] = row[i];
  });
  return record;
}

const CALLED = {
  patient_id: "p1",
  scheduled_date: "2026-12-04",
  followup_type: "week_2",
  contact_attempted_date: "2026-12-18",
  contact_successful: "yes",
  contact_method: "phone",
};

test("followups 1. happy path: every field saved inside the Followups Table", () => {
  const code = setup();
  const answer = post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, {
      socket_fit_ok: "yes",
      device_in_use: "yes",
      pain_reported: "no",
      skin_damage_reported: "unknown",
      action_needed: "none",
      notes: "=IMPORTRANGE(1) and 0820000000 stay as text",
    }),
  });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.contact_logged, true);
  assert.match(answer.followup_id, /^uuid-/);

  // Written with one appendCells request that names the Table.
  const update = code.sheetsApiCalls.find((c) => c.method === "batchUpdate");
  assert.equal(update.body.requests[0].appendCells.tableId, TABLE_ID);
  assert.equal(code.tabs.Followups.rows.length, 2);

  const row = followupRow(code, 1);
  assert.equal(row.followup_id, answer.followup_id);
  assert.equal(row.patient_id, "p1");
  // Dates are real date cells for exactly that day in South Africa.
  assert.equal(row.scheduled_date.getTime(), sheetDateCell("2026-12-04").getTime());
  assert.equal(row.contact_attempted_date.getTime(), sheetDateCell("2026-12-18").getTime());
  assert.equal(row.completed_at.toISOString(), NOW.toISOString());
  assert.equal(row.completed_by, NURSE);
  assert.equal(row.contact_successful, "yes");
  assert.equal(row.action_needed, "none");
  assert.equal(row.notes, "=IMPORTRANGE(1) and 0820000000 stay as text");
  // Text goes in as stringValue, which the API never runs as a formula.
  const notesCell = update.body.requests[0].appendCells.rows[0].values[12];
  assert.deepEqual(JSON.parse(JSON.stringify(notesCell)), {
    userEnteredValue: { stringValue: "=IMPORTRANGE(1) and 0820000000 stay as text" },
  });
});

test("followups 2. unknown patient_id is refused and nothing is written", () => {
  const code = setup();
  const answer = post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, { patient_id: "nobody" }),
  });
  assert.equal(answer.ok, false);
  assert.equal(answer.error, "No patient with patient_id nobody was found on the Patients tab.");
  assert.equal(code.tabs.Followups.rows.length, 1);
  assert.equal(code.tabs["Audit Log"].rows.length, 1);
});

test("followups 3. a followup_type outside the list is refused", () => {
  const code = setup();
  const answer = post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, { followup_type: "week_3" }),
  });
  assert.equal(answer.ok, false);
  assert.equal(
    answer.error,
    "followup_type must be one of: week_2, week_6, month_3, month_6, year_1, ad_hoc."
  );
  assert.equal(code.tabs.Followups.rows.length, 1);
});

test("followups 4. a contact_successful outside yes, no, partial is refused", () => {
  const code = setup();
  const answer = post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, { contact_successful: "maybe" }),
  });
  assert.equal(answer.ok, false);
  assert.equal(answer.error, "contact_successful must be one of: yes, no, partial.");
  // The other dropdown columns are checked too, because the Table rejects them.
  const badMethod = post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, { contact_method: "email" }),
  });
  assert.match(badMethod.error, /^contact_method must be one of: phone, sms/);
  assert.equal(code.tabs.Followups.rows.length, 1);
});

test("followups 5. server-filled fields sent by the caller are ignored", () => {
  const code = setup();
  const forged = {
    followup_id: "forged-id",
    completed_at: "2000-01-01T00:00:00.000Z",
    completed_by: "someone-else@example.com",
  };
  // Scheduled only, no contact: completed_at and completed_by stay blank.
  const planned = post(code, {
    action: "addFollowup",
    followup: Object.assign(
      { patient_id: "p1", scheduled_date: "2027-01-15", followup_type: "week_6" },
      forged
    ),
  });
  assert.equal(planned.ok, true, planned.error);
  assert.equal(planned.contact_logged, false);
  let row = followupRow(code, 1);
  assert.notEqual(row.followup_id, "forged-id");
  assert.equal(row.completed_at, "");
  assert.equal(row.completed_by, "");

  // A logged contact: filled in by the server with the signed-in person.
  post(code, { action: "addFollowup", followup: Object.assign({}, CALLED, forged) });
  row = followupRow(code, 2);
  assert.notEqual(row.followup_id, "forged-id");
  assert.equal(row.completed_at.toISOString(), NOW.toISOString());
  assert.equal(row.completed_by, NURSE);
});

test("followups 6. the Audit Log gets a create_followup row", () => {
  const code = setup();
  post(code, { action: "addFollowup", followup: CALLED });
  post(code, {
    action: "addFollowup",
    followup: { patient_id: "p1", scheduled_date: "2027-01-15", followup_type: "month_3" },
  });
  const audit = code.tabs["Audit Log"].rows;
  assert.equal(audit.length, 3);
  assert.equal(audit[1][0].toISOString(), NOW.toISOString()); // a real date and time
  assert.deepEqual(audit[1].slice(1, 5), ["'" + NURSE, "'create_followup", "'p1", "'Followups"]);
  assert.equal(
    audit[1][5],
    "'addFollowup week_2 (Demo Clinic): logged as a completed contact, reached"
  );
  assert.equal(
    audit[2][5],
    "'addFollowup month_3 (Demo Clinic): scheduled only, no contact logged"
  );
});

test("followups 7. doPost sends addFollowup and addPatient to the right function", () => {
  const code = setup();
  const followup = post(code, { action: "addFollowup", followup: CALLED });
  assert.equal(followup.ok, true, followup.error);
  assert.ok(followup.followup_id);
  const patient = post(code, {
    action: "addPatient",
    patient: { full_name: "TEST Person", primary_phone: "0820000009" },
  });
  assert.equal(patient.ok, true, patient.error);
  assert.ok(patient.patient_id);
  assert.equal(code.tabs.Followups.rows.length, 2);
  assert.equal(code.tabs.Patients.rows.length, 3);
});

test("followups 8. a request with no action still adds a patient, as before", () => {
  const code = setup();
  const answer = post(code, {
    patient: { full_name: "TEST Old Caller", primary_phone: "0820000010" },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.ok(answer.patient_id);
  assert.equal(code.tabs.Patients.rows[2][1], "'TEST Old Caller");
  // An action that is not on the list is still refused.
  const unknown = post(code, { action: "deleteFollowup" });
  assert.equal(unknown.code, "bad_request");
  assert.equal(
    unknown.error,
    'Unknown action. Use "getDashboard", "getInsights", "getInsightsDrilldown", "addPatient", ' +
      '"addFollowup", "getPatient", ' +
      '"updatePatient", "updateFollowup", "logAgainstFollowup", "addDevice" or "updateDevice".'
  );
});

test("followups 9. required fields, date shape, and a contact without its date are refused", () => {
  const code = setup();
  const missing = post(code, { action: "addFollowup", followup: { patient_id: "p1" } });
  assert.equal(missing.error, "Missing required field(s): scheduled_date, followup_type.");
  const badDate = post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, { scheduled_date: "04/12/2026" }),
  });
  assert.equal(
    badDate.error,
    "scheduled_date must be a date written as YYYY-MM-DD, for example 2026-12-18."
  );
  const noAttemptDate = post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, { contact_attempted_date: "" }),
  });
  assert.equal(
    noAttemptDate.error,
    "contact_attempted_date is required when contact_successful is filled in."
  );
  const notObject = post(code, { action: "addFollowup" });
  assert.equal(notObject.error, "followupData must be an object with follow-up fields.");
  assert.equal(code.tabs.Followups.rows.length, 1);

  // Capitals and spaces in a dropdown value are tidied, not refused.
  const tidy = post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, { contact_successful: " Yes ", contact_method: "PHONE" }),
  });
  assert.equal(tidy.ok, true, tidy.error);
  assert.equal(followupRow(code, 1).contact_successful, "yes");
  assert.equal(followupRow(code, 1).contact_method, "phone");
});

test("followups 10. a tab without a Table uses appendRow; no Sheets service gives a clear error", () => {
  const plainTab = setup({ tables: {} });
  const answer = post(plainTab, { action: "addFollowup", followup: CALLED });
  assert.equal(answer.ok, true, answer.error);
  const row = plainTab.tabs.Followups.rows[1];
  assert.equal(row[1], "'p1");
  assert.equal(row[2].getTime(), sheetDateCell("2026-12-04").getTime());

  const noService = setup({ noSheetsService: true });
  const refused = post(noService, { action: "addFollowup", followup: CALLED });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /Google Sheets API" advanced service is off/);
  assert.equal(noService.tabs.Followups.rows.length, 1);
  assert.equal(noService.tabs["Audit Log"].rows.length, 1, "no audit row for a failed write");
});

test("followups 11. pressing Called on an overdue row takes it off the dashboard", () => {
  // Planned week_2 follow-up on 4 Dec, never tried: 14 days late on 18 Dec.
  const planned = ["f1", "p1", sheetDateCell("2026-12-04"), "week_2"];
  while (planned.length < FOLLOWUP_HEADERS.length) planned.push("");
  const code = setup({ followupRows: [planned] });

  const before = post(code, { action: "getDashboard" });
  assert.equal(before.overdue_count, 1);
  assert.equal(before.overdue_patients[0].scheduled_date, "2026-12-04");

  // The dashboard's "Attempted, No" button: still open afterwards.
  post(code, {
    action: "addFollowup",
    followup: Object.assign({}, CALLED, { contact_successful: "no" }),
  });
  const afterNo = post(code, { action: "getDashboard" });
  assert.equal(afterNo.overdue_count, 1, "a call with no answer keeps it on the list, once");

  // The dashboard's "Called" button sends the overdue row's own values.
  post(code, { action: "addFollowup", followup: CALLED });
  const after = post(code, { action: "getDashboard" });
  assert.equal(after.overdue_count, 0);
  assert.deepEqual(after.overdue_patients, []);
  assert.equal(after.contact_attempts_30d, 2);
  assert.equal(after.contact_successes_30d, 1);
  assert.equal(after.contact_success_rate_30d, 50);
});

/** Followups set up like the live Table, where scheduled_date has the Date column type. */
const TYPED_TABLE = {
  Followups: {
    tableId: TABLE_ID,
    columnNames: FOLLOWUP_HEADERS,
    columnTypes: { scheduled_date: "DATE" },
  },
};

test("followups 12. a typed Date column in the Table: the row and the audit row are both saved", () => {
  const code = setup({ tables: TYPED_TABLE });
  const answer = post(code, { action: "addFollowup", followup: CALLED });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.format_note, undefined);
  assert.doesNotThrow(() => code.endExecution(), "nothing is refused when the run ends");

  // Values only: a number format on the typed column would cancel the request.
  const update = code.sheetsApiCalls.find((c) => c.method === "batchUpdate");
  assert.equal(update.body.requests[0].appendCells.fields, "userEnteredValue");
  assert.equal(
    update.body.requests[0].appendCells.sheetId,
    code.tabs.Followups.getSheetId(),
    "names the Followups tab, not tab 0"
  );

  const row = followupRow(code, 1);
  assert.equal(row.followup_id, answer.followup_id);
  assert.equal(row.scheduled_date.getTime(), sheetDateCell("2026-12-04").getTime());
  assert.equal(row.contact_attempted_date.getTime(), sheetDateCell("2026-12-18").getTime());
  assert.equal(row.completed_at.toISOString(), NOW.toISOString());
  // Untyped date columns get their display format; scheduled_date keeps its type's.
  const formats = code.tabs.Followups.numberFormats;
  assert.equal(formats["2,5"], "dd/mm/yyyy");
  assert.equal(formats["2,14"], "dd/mm/yyyy hh:mm:ss");
  assert.equal(formats["2,3"], undefined);
  assert.equal(code.tabs["Audit Log"].rows.length, 2);
  assert.match(String(code.tabs["Audit Log"].rows[1][2]), /create_followup$/);
});

test("followups 13. a refused display format is reported, and the row and audit row stay", () => {
  const code = setup({ tables: TYPED_TABLE });
  // contact_attempted_date refuses formats too, but the Sheets API does not
  // say so, so the backend tries and Sheets says no.
  code.tabs.Followups.typedColumns.push(5);
  const answer = post(code, { action: "addFollowup", followup: CALLED });
  assert.equal(answer.ok, true, answer.error);
  assert.match(answer.format_note, /^The row was saved, but its date display format/);
  assert.doesNotThrow(() => code.endExecution());
  assert.equal(followupRow(code, 1).followup_id, answer.followup_id);
  assert.equal(code.tabs["Audit Log"].rows.length, 2);
});

test("followups 14. the Audit Log only calls a reached patient a completed contact", () => {
  const code = setup();
  const results = ["yes", "no", "partial", ""];
  results.forEach((result) => {
    const followup = Object.assign({}, CALLED, { contact_successful: result });
    if (result === "") delete followup.contact_attempted_date;
    const answer = post(code, { action: "addFollowup", followup });
    assert.equal(answer.ok, true, answer.error);
  });
  const endings = code.tabs["Audit Log"].rows.slice(1).map((row) => row[5].split(": ")[1]);
  assert.deepEqual(endings, [
    "logged as a completed contact, reached",
    "logged as an attempted contact, no answer",
    "logged as an attempted contact, partly reached",
    "scheduled only, no contact logged",
  ]);
});
