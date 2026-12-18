/**
 * Offline tests for how dates are written to the Sheet (toCellValue_) and for
 * the two date migration functions in backend/Code.gs.
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCode, sheetDateCell, formatDay, SA_TIME_ZONE } = require("./load-code");

const NOW = new Date("2026-12-18T10:00:00+02:00");
const AUDIT_HEADERS = [
  "timestamp",
  "user_email",
  "action",
  "patient_id",
  "tab_affected",
  "details",
];

const isDate = (v) => Object.prototype.toString.call(v) === "[object Date]";

test("dates 1. toCellValue_ turns YYYY-MM-DD into a Date at midnight in South Africa", () => {
  const code = loadCode({ now: NOW });
  const cell = code.toCellValue_("2025-07-24", SA_TIME_ZONE);
  assert.ok(isDate(cell), "a real Date, not text");
  // Midnight in Johannesburg is 22:00 UTC the day before.
  assert.equal(cell.toISOString(), "2025-07-23T22:00:00.000Z");
  // So the Sheet (which shows dates in Johannesburg time) shows 24 July, not 23.
  assert.equal(formatDay(cell, SA_TIME_ZONE), "2025-07-24");
  // Spaces and a typed apostrophe in front don't stop it being a date.
  assert.equal(code.toCellValue_(" 2025-07-24 ", SA_TIME_ZONE).getTime(), cell.getTime());
});

test("dates 2. toCellValue_ turns a UTC timestamp into a Date at that exact moment", () => {
  const code = loadCode({ now: NOW });
  const cell = code.toCellValue_("2026-12-17T14:05:09.123Z", SA_TIME_ZONE);
  assert.ok(isDate(cell));
  assert.equal(cell.toISOString(), "2026-12-17T14:05:09.123Z");
  // A Date passed in is kept as it is.
  const moment = new Date("2026-12-18T08:00:00Z");
  assert.equal(code.toCellValue_(moment, SA_TIME_ZONE), moment);
});

test("dates 3. every other string stays apostrophe text; numbers and booleans unchanged", () => {
  const code = loadCode({ now: NOW });
  const asText = {
    "0820000000": "'0820000000", // phone number keeps its leading 0
    "DEMO Thandi Mokoena": "'DEMO Thandi Mokoena",
    '=HYPERLINK("http://x")': '\'=HYPERLINK("http://x")', // formula injection stays text
    "2026-02-30": "'2026-02-30", // looks like a date but is not a real one
    "2026-12-18 10:00": "'2026-12-18 10:00", // not one of the two date shapes
    "24/07/2025": "'24/07/2025", // only YYYY-MM-DD is read as a date
    "2026-12-18T10:00:00+02:00": "'2026-12-18T10:00:00+02:00", // timestamps must end in Z
  };
  Object.keys(asText).forEach((input) => {
    assert.equal(code.toCellValue_(input, SA_TIME_ZONE), asText[input], input);
  });
  assert.equal(code.toCellValue_(12.5, SA_TIME_ZONE), 12.5);
  assert.equal(code.toCellValue_(true, SA_TIME_ZONE), true);
  assert.equal(code.toCellValue_("   ", SA_TIME_ZONE), "");
  assert.equal(code.toCellValue_(null, SA_TIME_ZONE), "");
});

test("dates 4. a written date cell reads back as the same day in the dashboard maths", () => {
  const code = loadCode({ now: NOW });
  ["2025-07-24", "2026-01-01", "2026-12-31", "2028-02-29"].forEach((day) => {
    const cell = code.toCellValue_(day, SA_TIME_ZONE);
    assert.equal(code.dayNumberToText_(code.toDayNumber_(cell, SA_TIME_ZONE)), day);
  });
  // A zone with daylight saving: the day clocks go forward in London.
  const london = code.toCellValue_("2026-03-29", "Europe/London");
  assert.equal(formatDay(london, "Europe/London"), "2026-03-29");
  assert.equal(code.dayNumberToText_(code.toDayNumber_(london, "Europe/London")), "2026-03-29");
});

test("dates 5. addPatient saves dates and timestamps as real dates shown dd/mm/yyyy", () => {
  const headers = ["patient_id", "full_name", "primary_phone", "date_of_birth", "created_at"];
  const code = loadCode({
    now: NOW,
    tabs: { Patients: [headers], "Audit Log": [AUDIT_HEADERS] },
  });
  const result = code.addPatient({
    full_name: "TEST Person",
    primary_phone: "0820000000",
    date_of_birth: "1980-01-01",
  });
  assert.equal(result.ok, true);
  const row = code.tabs.Patients.rows[1];
  assert.equal(row[2], "'0820000000");
  assert.equal(row[3].toISOString(), "1979-12-31T22:00:00.000Z");
  assert.equal(row[4].toISOString(), NOW.toISOString());
  const formats = code.tabs.Patients.numberFormats;
  assert.equal(formats["2,4"], "dd/mm/yyyy", "date_of_birth shows as a date");
  assert.equal(formats["2,5"], "dd/mm/yyyy hh:mm:ss", "created_at shows date and time");
  assert.equal(formats["2,3"], undefined, "the phone cell's format is not touched");
  // The audit row's timestamp is a real date too.
  assert.equal(code.tabs["Audit Log"].rows[1][0].toISOString(), NOW.toISOString());
});

/** A Patients tab as addPatient left it before this change: dates as apostrophe text. */
function oldPatientsTab() {
  return [
    ["patient_id", "full_name", "primary_phone", "date_of_birth", "fitting_date", "created_at"],
    ["p1", "DEMO One", "0820000001", "'1980-05-14", "2025-07-10", "'2026-12-17T14:05:09.123Z"],
    ["p2", "DEMO Two", "0820000002", "", "24 July 2025", "2026-12-17T15:00:00.000Z"],
    ["p3", "DEMO Three", "0820000003", sheetDateCell("1975-01-31"), "2025-08-01", ""],
  ];
}

test("dates 6. Patients migration converts text dates, leaves the rest, and is safe to re-run", () => {
  const code = loadCode({ now: NOW, tabs: { Patients: oldPatientsTab() } });
  const first = JSON.parse(JSON.stringify(code.migrateTextDatesToRealDates()));
  assert.equal(first.ok, true);
  assert.equal(first.changed, 5);
  assert.equal(first.skipped, 1, "p3's date_of_birth was already a date");
  assert.equal(first.blank, 2);
  assert.deepEqual(first.unreadable, [{ row: 3, column: "fitting_date", value: "24 July 2025" }]);
  assert.deepEqual(first.missing_columns, [
    "amputation_date",
    "assessment_date",
    "consent_signed_date",
    "updated_at",
  ]);

  const rows = code.tabs.Patients.rows;
  assert.equal(rows[1][3].toISOString(), "1980-05-13T22:00:00.000Z"); // 14 May 1980 in SA
  assert.equal(rows[1][4].toISOString(), "2025-07-09T22:00:00.000Z"); // 10 July 2025 in SA
  assert.equal(rows[1][5].toISOString(), "2026-12-17T14:05:09.123Z");
  assert.equal(rows[2][4], "24 July 2025", "unreadable text is left for a person to fix");
  assert.equal(rows[1][2], "0820000001", "other columns are not touched");
  // Whole date columns, down to the last row of the tab, show as dates.
  assert.equal(code.tabs.Patients.numberFormats["1000,4"], "dd/mm/yyyy");
  assert.equal(code.tabs.Patients.numberFormats["2,6"], "dd/mm/yyyy hh:mm:ss");

  const before = rows.map((r) => r.map((v) => (isDate(v) ? v.getTime() : v)));
  const second = JSON.parse(JSON.stringify(code.migrateTextDatesToRealDates()));
  assert.equal(second.changed, 0, "a second run changes nothing");
  assert.equal(second.skipped, 6);
  const after = rows.map((r) => r.map((v) => (isDate(v) ? v.getTime() : v)));
  assert.deepEqual(after, before);
});

/** A Followups tab like the live one before the fix: completed_at still text. */
function oldFollowupsTab() {
  return [
    ["followup_id", "patient_id", "scheduled_date", "contact_attempted_date", "completed_at"],
    [
      "f1",
      "p1",
      sheetDateCell("2025-07-24"),
      sheetDateCell("2025-07-24"),
      "2025-07-24T09:00:00.000Z",
    ],
    ["f2", "p1", sheetDateCell("2026-12-04"), "", ""],
    ["f3", "p1", "2026-12-20", "", ""],
  ];
}

/** The Followups Table as the live Sheet has it: only scheduled_date has a type. */
const FOLLOWUPS_TABLE = {
  Followups: {
    tableId: "1391324416",
    columnNames: oldFollowupsTab()[0],
    columnTypes: { scheduled_date: "DATE" },
  },
};

test("dates 7. Followups migration converts text, keeps the typed Table column's format, and the change sticks", () => {
  const code = loadCode({
    now: NOW,
    tabs: { Followups: oldFollowupsTab() },
    tables: FOLLOWUPS_TABLE,
  });
  const result = JSON.parse(JSON.stringify(code.migrateFollowupDatesToRealDates()));
  assert.equal(result.ok, true);
  assert.equal(result.changed, 2); // f1 completed_at and f3 scheduled_date
  assert.equal(result.skipped, 3);
  assert.deepEqual(result.kept_table_format, ["scheduled_date"]);
  assert.deepEqual(result.format_problems, [], "the typed column is not even tried");
  // The end of the run (when Apps Script sends what is left) is refused nothing.
  assert.doesNotThrow(() => code.endExecution());

  const sheet = code.tabs.Followups;
  assert.equal(sheet.rows[3][2].toISOString(), "2026-12-19T22:00:00.000Z");
  assert.equal(sheet.rows[1][4].toISOString(), "2025-07-24T09:00:00.000Z");
  assert.equal(sheet.numberFormats["2,5"], "dd/mm/yyyy hh:mm:ss");
  assert.equal(sheet.numberFormats["2,4"], "dd/mm/yyyy");
  assert.equal(sheet.numberFormats["2,3"], undefined, "scheduled_date keeps its own type");

  const again = JSON.parse(JSON.stringify(code.migrateFollowupDatesToRealDates()));
  assert.equal(again.changed, 0);
  assert.equal(again.skipped, 5);
});

test("dates 9. a refused column format is reported and cannot undo the converted values", () => {
  // Without the Sheets service the migration cannot see which column is
  // typed, so it tries scheduled_date and Sheets refuses. Before the fix,
  // that refusal came at the end of the run and threw away every change
  // while the result still said they were made.
  const code = loadCode({
    now: NOW,
    tabs: { Followups: oldFollowupsTab() },
    tables: FOLLOWUPS_TABLE,
    noSheetsService: true,
  });
  const result = JSON.parse(JSON.stringify(code.migrateFollowupDatesToRealDates()));
  assert.equal(result.ok, true);
  assert.equal(result.changed, 2);
  assert.equal(result.format_problems.length, 1);
  assert.match(result.format_problems[0], /^scheduled_date: You can't set the number format/);
  assert.doesNotThrow(() => code.endExecution());

  const sheet = code.tabs.Followups;
  assert.equal(sheet.rows[1][4].toISOString(), "2025-07-24T09:00:00.000Z", "converted value kept");
  assert.equal(sheet.numberFormats["2,5"], "dd/mm/yyyy hh:mm:ss", "later columns still formatted");
});

test("dates 8. migration writes neighbouring changed rows together and reports a missing tab", () => {
  const rows = [["patient_id", "date_of_birth"]];
  for (let i = 1; i <= 6; i++) rows.push(["p" + i, i === 4 ? "" : "1990-01-0" + i]);
  const code = loadCode({ now: NOW, tabs: { Patients: rows } });
  const sheet = code.tabs.Patients;
  const writes = [];
  const realGetRange = sheet.getRange;
  sheet.getRange = (row, col, numRows, numCols) => {
    const range = realGetRange(row, col, numRows, numCols);
    const realSetValues = range.setValues;
    range.setValues = (values) => {
      writes.push([row, numRows]);
      return realSetValues(values);
    };
    return range;
  };
  const result = code.migrateTextDatesToRealDates();
  assert.equal(result.changed, 5);
  assert.deepEqual(writes, [
    [2, 3], // rows 2 to 4 in one call
    [6, 2], // rows 6 and 7 in another; row 5 is blank
  ]);

  const noTab = loadCode({ now: NOW, tabs: {} });
  assert.deepEqual(JSON.parse(JSON.stringify(noTab.migrateFollowupDatesToRealDates())), {
    ok: false,
    error: 'Tab "Followups" was not found in the spreadsheet.',
  });
});

/** An Audit Log like the live one: older rows with text timestamps, newer ones real. */
function oldAuditTab() {
  return [
    AUDIT_HEADERS,
    ["2026-12-17T18:22:40.482Z", "owner@example.com", "create_patient", "p1", "Patients", "a"],
    ["'2026-12-18T01:45:52.438Z", "owner@example.com", "create_followup", "p1", "Followups", "b"],
    [
      new Date("2026-12-18T16:00:00Z"),
      "owner@example.com",
      "view_patient",
      "p1",
      "Patients",
      "2026-12-18 is in this text but it is not a timestamp column",
    ],
  ];
}

test("dates 10. Audit Log migration turns text timestamps into real dates at the same moment", () => {
  const code = loadCode({ now: NOW, tabs: { "Audit Log": oldAuditTab() } });
  const result = JSON.parse(JSON.stringify(code.migrateAuditLogTimestamps()));
  assert.equal(result.ok, true);
  assert.equal(result.tab, "Audit Log");
  assert.equal(result.changed, 2);
  assert.equal(result.skipped, 1, "the newer row was already a real date");
  assert.deepEqual(result.unreadable, []);

  const rows = code.tabs["Audit Log"].rows;
  assert.ok(isDate(rows[1][0]));
  assert.equal(rows[1][0].toISOString(), "2026-12-17T18:22:40.482Z");
  assert.equal(rows[2][0].toISOString(), "2026-12-18T01:45:52.438Z");
  assert.equal(rows[3][0].toISOString(), "2026-12-18T16:00:00.000Z");
  // Only the timestamp column is touched.
  assert.equal(rows[3][5], "2026-12-18 is in this text but it is not a timestamp column");
  assert.equal(rows[1][2], "create_patient");
  assert.equal(code.tabs["Audit Log"].numberFormats["2,1"], "dd/mm/yyyy hh:mm:ss");
});

test("dates 11. Audit Log migration run a second time changes nothing", () => {
  const code = loadCode({ now: NOW, tabs: { "Audit Log": oldAuditTab() } });
  code.migrateAuditLogTimestamps();
  const before = code.tabs["Audit Log"].rows.map((r) =>
    r.map((v) => (isDate(v) ? v.getTime() : v))
  );
  const again = JSON.parse(JSON.stringify(code.migrateAuditLogTimestamps()));
  assert.equal(again.ok, true);
  assert.equal(again.changed, 0);
  assert.equal(again.skipped, 3);
  const after = code.tabs["Audit Log"].rows.map((r) => r.map((v) => (isDate(v) ? v.getTime() : v)));
  assert.deepEqual(after, before);
});
