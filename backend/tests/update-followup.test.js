/**
 * Offline tests for updateFollowup and logAgainstFollowup in backend/Code.gs,
 * and for how doPost routes their two actions.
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

const PATIENT_HEADERS = ["patient_id", "full_name", "primary_phone", "status"];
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
const col = (name) => FOLLOWUP_HEADERS.indexOf(name);

/** One fake follow-up row. contact adds a logged call to it. */
function followupRow(id, scheduled, type, contact) {
  const row = FOLLOWUP_HEADERS.map(() => "");
  row[col("followup_id")] = id;
  row[col("patient_id")] = "p1";
  row[col("scheduled_date")] = sheetDateCell(scheduled);
  row[col("followup_type")] = type;
  if (contact) {
    row[col("contact_attempted_date")] = sheetDateCell(contact.date);
    row[col("contact_successful")] = contact.result;
    row[col("contact_method")] = "phone";
    row[col("completed_by")] = "earlier@clinic.org";
    row[col("completed_at")] = new Date("2026-12-10T08:00:00Z");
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
 * Loads Code.gs with one patient and three follow-ups:
 *   f-planned  month_3 on 2026-12-27, nothing logged, with a planning note
 *   f-noanswer week_6 on 2026-12-04, a "no" call logged on 2026-12-10
 *   f-done     week_2 on 2026-11-20, a "yes" call logged
 * Followups is a Table with a typed scheduled_date column, like the live Sheet.
 */
function setup(extra) {
  const planned = followupRow("f-planned", "2026-12-27", "month_3");
  planned[col("notes_free_text")] = "'Ask about the new liner.";
  return loadCode(
    Object.assign(
      {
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
          Patients: [PATIENT_HEADERS, ["p1", "DEMO Ayanda Zulu", "0820000001", "active"]],
          Followups: [
            FOLLOWUP_HEADERS,
            planned,
            followupRow("f-noanswer", "2026-12-04", "week_6", { date: "2026-12-10", result: "no" }),
            followupRow("f-done", "2026-11-20", "week_2", { date: "2026-11-21", result: "yes" }),
          ],
          "Audit Log": [AUDIT_HEADERS],
          Staff: [STAFF_HEADERS, [NURSE, "Nurse", "staff", "yes", "", ""]],
        },
      },
      extra || {}
    )
  );
}

/** Sends a request through doPost and returns the parsed answer. */
function post(code, body, email) {
  const request = Object.assign({ id_token: "token-for:" + (email || NURSE) }, body);
  const output = code.doPost({ postData: { contents: JSON.stringify(request) } });
  return JSON.parse(output.getContent());
}

/** One Followups row (2 = the first under the header) as an object. */
function cells(code, rowNumber) {
  const row = code.tabs.Followups.getRange(rowNumber, 1, 1, FOLLOWUP_HEADERS.length).getValues()[0];
  const record = {};
  FOLLOWUP_HEADERS.forEach((h, i) => {
    record[h] = typeof row[i] === "string" ? row[i].replace(/^'/, "") : row[i];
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
// updateFollowup
// ---------------------------------------------------------------------------

test("update followup 1. happy path: a note change writes one cell and a log row", () => {
  const code = setup();
  const answer = post(code, {
    action: "updateFollowup",
    followup_id: "f-planned",
    changes: { notes_free_text: "  Moved to the afternoon.  " },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.changed_fields, ["notes_free_text"]);
  assert.equal(answer.followup.notes_free_text, "Moved to the afternoon.");
  assert.equal(answer.followup.scheduled_date, "2026-12-27");

  const row = cells(code, 2);
  assert.equal(row.notes_free_text, "Moved to the afternoon.");
  // Not a contact change, so who completed it stays empty.
  assert.equal(row.completed_at, "");
  assert.equal(row.completed_by, "");
  // The other rows are untouched.
  assert.equal(cells(code, 3).contact_successful, "no");

  const log = auditRows(code);
  assert.equal(log.length, 1);
  assert.equal(log[0].action, "update_followup");
  assert.equal(log[0].patient_id, "p1");
  assert.equal(log[0].tab_affected, "Followups");
  assert.equal(log[0].user_email, NURSE);
  assert.equal(log[0].details, "updateFollowup month_3 (Demo Clinic): changed notes_free_text");
  // Field names only: the note itself is not copied into the log.
  assert.doesNotMatch(log[0].details, /afternoon/);
  assert.doesNotThrow(() => code.endExecution());
});

test("update followup 2. locked and unknown fields are refused and nothing is written", () => {
  const code = setup();
  const before = JSON.stringify(code.tabs.Followups.rows);
  for (const field of ["followup_id", "patient_id"]) {
    const answer = post(code, {
      action: "updateFollowup",
      followup_id: "f-planned",
      changes: { [field]: "x" },
    });
    assert.equal(answer.ok, false, field);
    assert.match(answer.error, new RegExp("cannot be changed: " + field));
  }
  // Sent on their own, the author fields are dropped, which leaves nothing.
  for (const field of ["completed_at", "completed_by"]) {
    const answer = post(code, {
      action: "updateFollowup",
      followup_id: "f-planned",
      changes: { [field]: "x" },
    });
    assert.equal(answer.ok, false, field);
    assert.match(answer.error, /changes is empty/);
  }
  const unknown = post(code, {
    action: "updateFollowup",
    followup_id: "f-planned",
    changes: { favourite_colour: "blue" },
  });
  assert.equal(unknown.ok, false);
  assert.match(unknown.error, /Not a follow-up field that can be changed: favourite_colour/);
  const notText = post(code, {
    action: "updateFollowup",
    followup_id: "f-planned",
    changes: { notes_free_text: { a: 1 } },
  });
  assert.equal(notText.ok, false);
  assert.match(notText.error, /notes_free_text must be text/);

  assert.equal(JSON.stringify(code.tabs.Followups.rows), before);
  assert.equal(auditRows(code).length, 0);
});

test("update followup 3. a missing or unknown follow-up and empty changes are refused", () => {
  const code = setup();
  const missing = post(code, { action: "updateFollowup", changes: { notes_free_text: "x" } });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /followup_id is required/);

  const unknown = post(code, {
    action: "updateFollowup",
    followup_id: "f-nobody",
    changes: { notes_free_text: "x" },
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "not_found");
  assert.match(unknown.error, /No follow-up with followup_id f-nobody/);

  const empty = post(code, { action: "updateFollowup", followup_id: "f-planned", changes: {} });
  assert.equal(empty.ok, false);
  assert.match(empty.error, /changes is empty/);
  assert.equal(auditRows(code).length, 0);
});

test("update followup 4. bad dropdowns, bad dates and emptied required fields are refused", () => {
  const code = setup();
  const before = JSON.stringify(code.tabs.Followups.rows);
  const cases = [
    [{ followup_type: "month_4" }, /followup_type must be one of/],
    [{ contact_successful: "maybe" }, /contact_successful must be one of/],
    [{ scheduled_date: "27/12/2026" }, /scheduled_date must be a date written as YYYY-MM-DD/],
    [{ scheduled_date: "" }, /cannot be left empty: scheduled_date/],
    [{ followup_type: " " }, /cannot be left empty: followup_type/],
    // A contact result on a row with no contact date.
    [{ contact_successful: "yes" }, /contact_attempted_date is required/],
  ];
  for (const [changes, message] of cases) {
    const answer = post(code, { action: "updateFollowup", followup_id: "f-planned", changes });
    assert.equal(answer.ok, false, JSON.stringify(changes));
    assert.match(answer.error, message);
  }
  assert.equal(JSON.stringify(code.tabs.Followups.rows), before);
  assert.equal(auditRows(code).length, 0);
});

test("update followup 5. logging a contact fills completed_at and completed_by; clearing empties them", () => {
  const code = setup();
  const logged = post(code, {
    action: "updateFollowup",
    followup_id: "f-planned",
    changes: { contact_attempted_date: "2026-12-18", contact_successful: "YES" },
  });
  assert.equal(logged.ok, true, logged.error);
  assert.deepEqual(logged.changed_fields, ["contact_attempted_date", "contact_successful"]);
  let row = cells(code, 2);
  assert.equal(row.contact_successful, "yes"); // dropdown case tidied
  assert.equal(row.contact_attempted_date.getTime(), sheetDateCell("2026-12-18").getTime());
  assert.equal(code.tabs.Followups.numberFormats["2,5"], "dd/mm/yyyy");
  assert.equal(row.completed_at.toISOString(), NOW.toISOString());
  assert.equal(row.completed_by, NURSE);
  assert.match(auditRows(code)[0].details, /; logged as a completed contact, reached$/);

  const cleared = post(code, {
    action: "updateFollowup",
    followup_id: "f-planned",
    changes: { contact_attempted_date: "", contact_successful: "" },
  });
  assert.equal(cleared.ok, true, cleared.error);
  row = cells(code, 2);
  assert.equal(row.contact_successful, "");
  assert.equal(row.completed_at, "");
  assert.equal(row.completed_by, "");
  assert.doesNotThrow(() => code.endExecution());
});

test("update followup 6. a save that changes nothing writes nothing and logs nothing", () => {
  const code = setup();
  const answer = post(code, {
    action: "updateFollowup",
    followup_id: "f-noanswer",
    changes: { contact_successful: "no", scheduled_date: "2026-12-04" },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.changed_fields, []);
  assert.equal(cells(code, 3).completed_by, "earlier@clinic.org");
  assert.equal(auditRows(code).length, 0);
});

test("update followup 7. someone not on the Staff tab cannot change a follow-up", () => {
  const code = setup();
  const answer = post(
    code,
    { action: "updateFollowup", followup_id: "f-planned", changes: { notes_free_text: "x" } },
    "stranger@example.com"
  );
  assert.equal(answer.ok, false);
  assert.equal(answer.code, "not_allowed");
  assert.equal(cells(code, 2).notes_free_text, "Ask about the new liner.");
});

// ---------------------------------------------------------------------------
// logAgainstFollowup
// ---------------------------------------------------------------------------

test("log against 1. a planned follow-up gets the call in the same row, notes kept", () => {
  const code = setup();
  const answer = post(code, {
    action: "logAgainstFollowup",
    followup_id: "f-planned",
    contact: { contact_successful: "yes", contact_method: "phone", notes_free_text: "Fits well." },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.mode, "updated");
  assert.equal(answer.followup_id, "f-planned");
  assert.equal(answer.contact_logged, true);
  // No second row for the same check-in.
  assert.equal(code.tabs.Followups.rows.length, 4);

  const row = cells(code, 2);
  assert.equal(row.contact_successful, "yes");
  // Today in South Africa, because the call left the date out.
  assert.equal(row.contact_attempted_date.getTime(), sheetDateCell("2026-12-18").getTime());
  assert.equal(row.notes_free_text, "Ask about the new liner.\nFits well.");
  assert.equal(row.completed_by, NURSE);
  assert.equal(answer.followup.notes_free_text, "Ask about the new liner.\nFits well.");

  const log = auditRows(code);
  assert.equal(log.length, 1);
  assert.equal(log[0].action, "update_followup");
  assert.match(log[0].details, /^logAgainstFollowup month_3 \(Demo Clinic\): changed /);
  assert.doesNotMatch(log[0].details, /Fits well|liner/);
});

test("log against 2. a row that already has a call keeps it; the new call is a new row", () => {
  const code = setup();
  const answer = post(code, {
    action: "logAgainstFollowup",
    followup_id: "f-noanswer",
    contact: { contact_successful: "partial", contact_attempted_date: "2026-12-18" },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.mode, "added");
  assert.notEqual(answer.followup_id, "f-noanswer");
  assert.equal(code.tabs.Followups.rows.length, 5);

  // The earlier "No answer" is untouched.
  const old = cells(code, 3);
  assert.equal(old.contact_successful, "no");
  assert.equal(old.completed_by, "earlier@clinic.org");
  // The new row belongs to the same check-in: same patient, type and date.
  const added = cells(code, 5);
  assert.equal(added.followup_id, answer.followup_id);
  assert.equal(added.patient_id, "p1");
  assert.equal(added.followup_type, "week_6");
  assert.equal(added.scheduled_date.getTime(), sheetDateCell("2026-12-04").getTime());
  assert.equal(added.contact_successful, "partial");
  assert.equal(auditRows(code)[0].action, "create_followup");
});

test("log against 3. a call with no result, or with check-in fields, is refused", () => {
  const code = setup();
  const noResult = post(code, {
    action: "logAgainstFollowup",
    followup_id: "f-planned",
    contact: { contact_method: "phone" },
  });
  assert.equal(noResult.ok, false);
  assert.match(noResult.error, /contact_successful is required/);

  const extra = post(code, {
    action: "logAgainstFollowup",
    followup_id: "f-planned",
    contact: { contact_successful: "yes", patient_id: "p2", scheduled_date: "2027-01-01" },
  });
  assert.equal(extra.ok, false);
  assert.match(extra.error, /not: patient_id, scheduled_date/);

  const unknown = post(code, {
    action: "logAgainstFollowup",
    followup_id: "f-nobody",
    contact: { contact_successful: "yes" },
  });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, "not_found");
  assert.equal(code.tabs.Followups.rows.length, 4);
  assert.equal(auditRows(code).length, 0);
});

test("log against 4. a busy lock saves nothing, and the lock is let go after a save", () => {
  const busy = setup({ lockBusy: true });
  const answer = post(busy, {
    action: "logAgainstFollowup",
    followup_id: "f-planned",
    contact: { contact_successful: "yes" },
  });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /Another save was busy/);
  assert.equal(cells(busy, 2).contact_successful, "");

  const code = setup();
  post(code, {
    action: "logAgainstFollowup",
    followup_id: "f-planned",
    contact: { contact_successful: "yes" },
  });
  assert.equal(code.lock.held, false);
});

// ---------------------------------------------------------------------------
// Who had the contact stays with the follow-up (her rule, 19 Dec 2026)
// ---------------------------------------------------------------------------
// completed_by and completed_at say who had the contact and observed the
// signs. An edit by someone else must never change them; the Audit Log
// records the editor instead.

const NURSE_A = "nurse-a@clinic.org";
const NURSE_B = "nurse-b@clinic.org";

/** The setup above, with both nurses on the Staff tab. */
function twoNurses() {
  const code = setup();
  code.tabs.Staff.rows.push(
    [NURSE_A, "Nurse A", "staff", "yes", "", ""],
    [NURSE_B, "Nurse B", "staff", "yes", "", ""]
  );
  return code;
}

/** Nurse A logs a Reached call; returns the new row's number and its author cells. */
function loggedByNurseA(code) {
  const added = post(
    code,
    {
      action: "addFollowup",
      followup: {
        patient_id: "p1",
        scheduled_date: "2026-12-17",
        followup_type: "ad_hoc",
        contact_successful: "yes",
        contact_attempted_date: "2026-12-17",
        contact_method: "phone",
      },
    },
    NURSE_A
  );
  assert.equal(added.ok, true, added.error);
  const rowNumber = code.tabs.Followups.rows.length;
  assert.equal(cells(code, rowNumber).completed_by, NURSE_A);
  // Pretend the call was logged two days ago, so a re-stamp to "now" would show.
  const loggedAt = new Date("2026-12-16T08:00:00Z");
  code.tabs.Followups.rows[rowNumber - 1][col("completed_at")] = loggedAt;
  return { id: added.followup_id, rowNumber, completedAt: String(loggedAt) };
}

test("authorship 1. an edit by nurse B keeps nurse A as completed_by and keeps completed_at", () => {
  const code = twoNurses();
  const a = loggedByNurseA(code);
  const answer = post(
    code,
    {
      action: "updateFollowup",
      followup_id: a.id,
      changes: { socket_fit_ok: "no", action_needed: "book_fitting_adjustment" },
    },
    NURSE_B
  );
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.changed_fields, ["socket_fit_ok", "action_needed"]);
  const row = cells(code, a.rowNumber);
  assert.equal(row.socket_fit_ok, "no");
  assert.equal(row.completed_by, NURSE_A);
  assert.equal(String(row.completed_at), a.completedAt);
  assert.equal(answer.followup.completed_by, NURSE_A);
});

test("authorship 2. completed_by sent by nurse B is ignored; the rest of the edit saves", () => {
  const code = twoNurses();
  const a = loggedByNurseA(code);
  const answer = post(
    code,
    {
      action: "updateFollowup",
      followup_id: a.id,
      changes: { completed_by: NURSE_B, notes_free_text: "Added from the handover note." },
    },
    NURSE_B
  );
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.changed_fields, ["notes_free_text"]);
  const row = cells(code, a.rowNumber);
  assert.equal(row.completed_by, NURSE_A);
  assert.equal(row.notes_free_text, "Added from the handover note.");
});

test("authorship 3. completed_at sent by nurse B is ignored too", () => {
  const code = twoNurses();
  const a = loggedByNurseA(code);
  const answer = post(
    code,
    {
      action: "updateFollowup",
      followup_id: a.id,
      changes: { completed_at: "2027-01-01T00:00:00.000Z", pain_reported: "yes" },
    },
    NURSE_B
  );
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.changed_fields, ["pain_reported"]);
  const row = cells(code, a.rowNumber);
  assert.equal(String(row.completed_at), a.completedAt);
  assert.equal(row.completed_by, NURSE_A);
});

test("authorship 4. the edit's Audit Log row names nurse B and the changed fields, no values", () => {
  const code = twoNurses();
  const a = loggedByNurseA(code);
  post(
    code,
    {
      action: "updateFollowup",
      followup_id: a.id,
      changes: { skin_damage_reported: "yes", action_needed: "escalate_clinical" },
    },
    NURSE_B
  );
  const log = auditRows(code);
  assert.equal(log.length, 2);
  assert.equal(log[0].action, "create_followup");
  assert.equal(log[0].user_email, NURSE_A);
  assert.equal(log[1].action, "update_followup");
  assert.equal(log[1].user_email, NURSE_B);
  assert.equal(log[1].patient_id, "p1");
  assert.match(log[1].details, /changed skin_damage_reported, action_needed/);
  assert.doesNotMatch(log[1].details, /escalate_clinical|\byes\b/);
});

test("authorship 5. logging a call on a planned row fills the author once; a later edit keeps it", () => {
  const code = twoNurses();
  const logged = post(
    code,
    {
      action: "updateFollowup",
      followup_id: "f-planned",
      changes: { contact_successful: "yes", contact_attempted_date: "2026-12-18" },
    },
    NURSE_A
  );
  assert.equal(logged.ok, true, logged.error);
  assert.equal(cells(code, 2).completed_by, NURSE_A);
  const edited = post(
    code,
    { action: "updateFollowup", followup_id: "f-planned", changes: { contact_method: "sms" } },
    NURSE_B
  );
  assert.equal(edited.ok, true, edited.error);
  assert.equal(cells(code, 2).completed_by, NURSE_A);
});
