/**
 * Offline tests for the Session 13 Devices tab in backend/Code.gs:
 * setupDevicesTab, addDevice, updateDevice and getDevicesForPatient (through
 * getPatient).
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCode, sheetDateCell } = require("./load-code");

const NOW = new Date("2026-12-20T10:00:00+02:00");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);
const CLIENT_ID = "test-client.apps.googleusercontent.com";
const NURSE = "nurse@clinic.org";
const PROSTHETIST = "prosthetist@clinic.org";

const PATIENT_HEADERS = ["patient_id", "full_name", "primary_phone", "status"];
const FOLLOWUP_HEADERS = ["followup_id", "patient_id", "scheduled_date", "followup_type"];
const AUDIT_HEADERS = [
  "timestamp",
  "user_email",
  "action",
  "patient_id",
  "tab_affected",
  "details",
];
const STAFF_HEADERS = ["email", "full_name", "role", "active", "added_at", "added_by"];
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

/** One Devices row, as the Sheet holds it. */
function deviceRow(id, patientId, fitted, status, fittedBy) {
  const values = {
    device_id: id,
    patient_id: patientId,
    device_type: "Prosthetic leg",
    side: "Left",
    level: "Transtibial (below knee)",
    construction: "Modular",
    fitted_date: sheetDateCell(fitted),
    fitted_by: fittedBy || PROSTHETIST,
    status: status,
    status_reason: "Not applicable",
    created_by: fittedBy || PROSTHETIST,
    created_at: new Date(fitted + "T09:00:00Z"),
  };
  return DEVICE_HEADERS.map((h) => (h in values ? values[h] : ""));
}

/**
 * Code.gs with two patients, two staff and, unless withoutDevicesTab,
 * a Devices Table holding the given rows.
 */
function setup(options) {
  const opts = options || {};
  const tabs = {
    Patients: [
      PATIENT_HEADERS,
      ["p1", "DEMO One", "'0820000001", "active"],
      ["p2", "DEMO Two", "'0820000002", "active"],
    ],
    Followups: [FOLLOWUP_HEADERS],
    "Audit Log": [AUDIT_HEADERS],
    Staff: [
      STAFF_HEADERS,
      [NURSE, "Nurse", "staff", "yes", "", ""],
      [PROSTHETIST, "Prosthetist", "staff", "yes", "", ""],
      ["gone@clinic.org", "Left the clinic", "staff", "no", "", ""],
    ],
  };
  const tables = {};
  if (!opts.withoutDevicesTab) {
    tabs.Devices = [DEVICE_HEADERS].concat(opts.devices || []);
    tables.Devices = {
      tableId: "devices-table",
      columnNames: DEVICE_HEADERS,
      columnTypes: { fitted_date: "DATE", status_change_date: "DATE", status: "DROPDOWN" },
    };
  }
  return loadCode({
    now: NOW,
    config: { GOOGLE_CLIENT_ID: CLIENT_ID },
    tokenInfo: fakeGoogle,
    tabs,
    tables,
  });
}

/** A value made inside Code.gs's sandbox, as an ordinary Node value. */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Sends a request through doPost as `email` (the nurse when left out). */
function post(code, body, email) {
  const request = Object.assign({ id_token: "token-for:" + (email || NURSE) }, body);
  return JSON.parse(code.doPost({ postData: { contents: JSON.stringify(request) } }).getContent());
}

/** The Devices rows as objects, with the apostrophe that keeps text as text removed. */
function devices(code) {
  return code.tabs.Devices.getRange(2, 1, code.tabs.Devices.rows.length - 1, DEVICE_HEADERS.length)
    .getValues()
    .map((row) =>
      Object.fromEntries(
        DEVICE_HEADERS.map((h, i) => [
          h,
          typeof row[i] === "string" ? row[i].replace(/^'/, "") : row[i],
        ])
      )
    );
}

/** The Audit Log rows after the header, as objects. */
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

const NEW_LEG = {
  device_type: "Prosthetic leg",
  side: "Right",
  level: "Transfemoral (above knee)",
  construction: "Modular",
  fitted_date: "2026-12-18",
  notes: "First fitting",
};

// ---------------------------------------------------------------------------
// setupDevicesTab
// ---------------------------------------------------------------------------

test("devices 1. setupDevicesTab builds the tab as a Table with dropdowns, date columns and widths, and a second run adds nothing", () => {
  const code = setup({ withoutDevicesTab: true });
  const result = code.ensureDevicesTab_(code.SpreadsheetApp.openById());
  assert.equal(result.ok, true, result.error);
  assert.equal(result.created_tab, true);
  assert.equal(result.created_table, true);
  assert.equal(result.fitted_by_note, "");

  const sheet = code.tabs.Devices;
  assert.deepEqual(plain(sheet.rows[0]), DEVICE_HEADERS);
  assert.equal(sheet.frozenRows, 1);

  // The Table: every category column is a dropdown with the brief's list,
  // and the two dates are Date columns (dd/mm/yyyy with a picker).
  const added = code.tables.Devices.added;
  assert.equal(added.name, "Devices");
  const column = (name) => added.columnProperties.find((c) => c.columnName === name);
  const listOf = (name) =>
    column(name).dataValidationRule.condition.values.map((v) => v.userEnteredValue);
  assert.equal(column("fitted_date").columnType, "DATE");
  assert.equal(column("status_change_date").columnType, "DATE");
  ["device_type", "side", "level", "construction", "status", "status_reason"].forEach((name) => {
    assert.equal(column(name).columnType, "DROPDOWN", name);
    assert.equal(column(name).dataValidationRule.condition.type, "ONE_OF_LIST", name);
  });
  assert.deepEqual(plain(listOf("construction")), ["Modular", "Exoskeletal", "Not recorded"]);
  assert.equal(listOf("level").length, 12);
  assert.equal(listOf("level")[11], "Not applicable");
  assert.equal(column("notes").columnType, undefined);

  // fitted_by takes an email from the Staff tab's email column.
  const fittedBy = sheet.validation[8];
  assert.equal(fittedBy.kind, "range");
  assert.equal(fittedBy.tab, "Staff");
  assert.equal(fittedBy.column, 1);
  assert.equal(fittedBy.allowInvalid, false);
  assert.equal(sheet.columnWidths[5], 230); // level

  const second = code.ensureDevicesTab_(code.SpreadsheetApp.openById());
  assert.equal(second.ok, true, second.error);
  assert.equal(second.created_tab, false);
  assert.equal(second.created_table, false);
  const addTableCalls = code.sheetsApiCalls.filter(
    (c) => c.method === "batchUpdate" && c.body.requests[0].addTable
  );
  assert.equal(addTableCalls.length, 1);
});

// ---------------------------------------------------------------------------
// addDevice
// ---------------------------------------------------------------------------

test("devices 2. addDevice writes the device inside the Devices Table, with the defaults and the signed-in fitter", () => {
  const code = setup();
  const answer = post(code, { action: "addDevice", patient_id: "p1", device: NEW_LEG });
  assert.equal(answer.ok, true, answer.error);
  assert.ok(answer.device_id);

  // Sent through the Sheets API with the Table's id, so the row lands inside it.
  const append = code.sheetsApiCalls.find((c) => c.method === "batchUpdate").body.requests[0]
    .appendCells;
  assert.equal(append.tableId, "devices-table");
  assert.equal(append.fields, "userEnteredValue");

  const saved = devices(code)[0];
  assert.equal(saved.device_id, answer.device_id);
  assert.equal(saved.patient_id, "p1");
  assert.equal(saved.device_type, "Prosthetic leg");
  assert.equal(saved.level, "Transfemoral (above knee)");
  assert.equal(saved.status, "Active");
  assert.equal(saved.status_reason, "Not applicable");
  assert.equal(saved.fitted_by, NURSE);
  assert.equal(saved.created_by, NURSE);
  assert.equal(saved.last_updated_by, "");
  assert.equal(saved.fitted_date.toISOString(), sheetDateCell("2026-12-18").toISOString());

  const audit = auditRows(code);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "create_device");
  assert.equal(audit[0].patient_id, "p1");
  assert.equal(audit[0].tab_affected, "Devices");
  assert.equal(audit[0].details, "addDevice (Demo Clinic): device " + answer.device_id);

  // Another active staff member can be named as the fitter.
  const byProsthetist = post(code, {
    action: "addDevice",
    patient_id: "p1",
    device: Object.assign({}, NEW_LEG, { fitted_by: PROSTHETIST.toUpperCase() }),
  });
  assert.equal(byProsthetist.ok, true, byProsthetist.error);
  assert.equal(devices(code)[1].fitted_by, PROSTHETIST);
  assert.equal(devices(code)[1].created_by, NURSE);
});

test("devices 3. addDevice refuses a missing patient, type or fitted date, a bad value, or a fitter not on the Staff tab", () => {
  const code = setup();
  const cases = [
    [{ patient_id: "", device: NEW_LEG }, "patient_id is required."],
    [
      { patient_id: "p1", device: Object.assign({}, NEW_LEG, { device_type: "" }) },
      "Missing required field(s): device_type.",
    ],
    [
      { patient_id: "p1", device: Object.assign({}, NEW_LEG, { fitted_date: undefined }) },
      "Missing required field(s): fitted_date.",
    ],
    [
      { patient_id: "p1", device: Object.assign({}, NEW_LEG, { fitted_date: "18/12/2026" }) },
      "fitted_date must be a date written as YYYY-MM-DD, for example 2026-12-18.",
    ],
    [
      { patient_id: "p1", device: Object.assign({}, NEW_LEG, { construction: "modular" }) },
      "construction must be one of: Modular; Exoskeletal; Not recorded.",
    ],
    [
      { patient_id: "p1", device: Object.assign({}, NEW_LEG, { fitted_by: "gone@clinic.org" }) },
      "fitted_by must be the email of an active member of the Staff tab.",
    ],
    [
      { patient_id: "p1", device: Object.assign({}, NEW_LEG, { colour: "beige" }) },
      "Not a column on the Devices tab: colour.",
    ],
    [
      { patient_id: "nobody", device: NEW_LEG },
      "No patient with patient_id nobody was found on the Patients tab.",
    ],
  ];
  cases.forEach(([body, expected]) => {
    const answer = post(code, Object.assign({ action: "addDevice" }, body));
    assert.equal(answer.ok, false, JSON.stringify(body));
    assert.equal(answer.error, expected);
  });
  assert.equal(code.tabs.Devices.rows.length, 1);
  assert.equal(auditRows(code).length, 0);
});

// ---------------------------------------------------------------------------
// updateDevice
// ---------------------------------------------------------------------------

test("devices 4. updateDevice keeps fitted_by, created_by and created_at when someone else edits, and records who did", () => {
  const code = setup({ devices: [deviceRow("d1", "p1", "2026-03-01", "Active")] });
  const createdBefore = devices(code)[0].created_at.toISOString();
  const answer = post(
    code,
    {
      action: "updateDevice",
      device_id: "d1",
      changes: {
        status: "Replacement needed",
        status_reason: "Socket no longer fits",
        status_change_date: "2026-12-20",
        // Sent by a caller, dropped without an error: the clinical signature stays.
        fitted_by: NURSE,
        created_by: NURSE,
        created_at: "2026-12-20T08:00:00.000Z",
      },
    },
    NURSE
  );
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(plain(answer.changed_fields), ["status", "status_reason", "status_change_date"]);
  const saved = devices(code)[0];
  assert.equal(saved.fitted_by, PROSTHETIST);
  assert.equal(saved.created_by, PROSTHETIST);
  assert.equal(saved.created_at.toISOString(), createdBefore);
  assert.equal(saved.status, "Replacement needed");
  assert.equal(saved.last_updated_by, NURSE);
  assert.equal(saved.last_updated_at.toISOString(), NOW.toISOString());
  assert.equal(answer.device.fitted_by, PROSTHETIST);
  assert.equal(answer.device.status_change_date, "2026-12-20");
});

test("devices 5. updateDevice refuses to change device_id or patient_id, and writes nothing", () => {
  const code = setup({ devices: [deviceRow("d1", "p1", "2026-03-01", "Active")] });
  const before = JSON.stringify(code.tabs.Devices.rows);
  [{ device_id: "d9" }, { patient_id: "p2", status: "Abandoned" }].forEach((changes) => {
    const answer = post(code, { action: "updateDevice", device_id: "d1", changes });
    assert.equal(answer.ok, false);
    assert.equal(answer.error, "These fields cannot be changed: " + Object.keys(changes)[0] + ".");
  });
  const unknown = post(code, {
    action: "updateDevice",
    device_id: "nope",
    changes: { notes: "x" },
  });
  assert.equal(unknown.code, "not_found");
  assert.equal(JSON.stringify(code.tabs.Devices.rows), before);
  assert.equal(auditRows(code).length, 0);
});

test("devices 6. updateDevice writes one Audit Log row naming the device and the changed fields, never their values", () => {
  const code = setup({ devices: [deviceRow("d1", "p1", "2026-03-01", "Active")] });
  const answer = post(code, {
    action: "updateDevice",
    device_id: "d1",
    changes: { status: "Abandoned", status_reason: "Skin damage or pain", construction: "Modular" },
  });
  assert.equal(answer.ok, true, answer.error);
  // construction was already Modular, so it is not a change.
  assert.deepEqual(plain(answer.changed_fields), ["status", "status_reason"]);
  const audit = auditRows(code);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "update_device");
  assert.equal(audit[0].patient_id, "p1");
  assert.equal(
    audit[0].details,
    "updateDevice (Demo Clinic): device d1 changed status, status_reason"
  );
  assert.doesNotMatch(audit[0].details, /Abandoned|Skin/);

  // Nothing changed: no row in the log, no last_updated_by.
  const again = post(code, {
    action: "updateDevice",
    device_id: "d1",
    changes: { status: "Abandoned" },
  });
  assert.deepEqual(plain(again.changed_fields), []);
  assert.equal(auditRows(code).length, 1);
});

// ---------------------------------------------------------------------------
// Reading devices
// ---------------------------------------------------------------------------

test("devices 7. getPatient brings the patient's devices newest fitted first, and the staff list for Fitted by", () => {
  const code = setup({
    devices: [
      deviceRow("d-old", "p1", "2024-02-10", "Decommissioned"),
      deviceRow("d-other", "p2", "2026-12-01", "Active"),
      deviceRow("d-new", "p1", "2026-03-01", "Active"),
      deviceRow("d-mid", "p1", "2025-05-20", "Abandoned"),
    ],
  });
  const read = code.getDevicesForPatient("p1");
  assert.equal(read.ok, true, read.error);
  assert.deepEqual(plain(read.devices.map((d) => d.device_id)), ["d-new", "d-mid", "d-old"]);
  assert.equal(read.devices[0].fitted_date, "2026-03-01");

  const answer = post(code, { action: "getPatient", patient_id: "p1" });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(
    answer.patient.devices.map((d) => d.device_id),
    ["d-new", "d-mid", "d-old"]
  );
  // Active staff only (plus the owner, who can always get in).
  assert.deepEqual(answer.staff_emails, [NURSE, PROSTHETIST, "blossworkflows@gmail.com"]);
  assert.match(auditRows(code)[0].details, /with 0 follow-ups and 3 devices$/);
});

test("devices 8. the patient page still opens before the Devices tab exists", () => {
  const code = setup({ withoutDevicesTab: true });
  const answer = post(code, { action: "getPatient", patient_id: "p1" });
  assert.equal(answer.ok, true, answer.error);
  assert.deepEqual(answer.patient.devices, []);
  assert.equal(answer.devices_tab_missing, true);
});
