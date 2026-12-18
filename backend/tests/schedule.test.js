/**
 * Offline tests for the daily follow-up scheduling in backend/Code.gs:
 * scheduleFollowups(), installDailyScheduleTrigger() and
 * removeDailyScheduleTrigger().
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const { loadCode, sheetDateCell, formatDay, SA_TIME_ZONE } = require("./load-code");

const NOW = new Date("2026-12-18T06:15:00+02:00"); // the trigger's morning run
const TABLE_ID = "1391324416";

const PATIENT_HEADERS = ["patient_id", "full_name", "status", "fitting_date"];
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

/** A Patients row. fitting is "YYYY-MM-DD" (stored as a real date cell), "" or any other value. */
function patient(id, status, fitting) {
  const fittingCell = /^\d{4}-\d{2}-\d{2}$/.test(fitting) ? sheetDateCell(fitting) : fitting;
  return [id, "DEMO " + id, status, fittingCell];
}

/** A Followups row for a patient and type, with only the first four columns filled. */
function followupRow(id, patientId, type, scheduledDay) {
  const row = FOLLOWUP_HEADERS.map(() => "");
  row[0] = id;
  row[1] = patientId;
  row[2] = sheetDateCell(scheduledDay);
  row[3] = type;
  return row;
}

/**
 * Loads Code.gs with the given Patients and Followups rows. Followups is a
 * Table whose scheduled_date column has the Date type, like the live Sheet.
 */
function setup(patientRows, followupRows, extra) {
  return loadCode(
    Object.assign(
      {
        now: NOW,
        tables: {
          Followups: {
            tableId: TABLE_ID,
            columnNames: FOLLOWUP_HEADERS,
            columnTypes: { scheduled_date: "DATE" },
          },
        },
        tabs: {
          Patients: [PATIENT_HEADERS].concat(patientRows),
          Followups: [FOLLOWUP_HEADERS].concat(followupRows || []),
          "Audit Log": [AUDIT_HEADERS],
        },
      },
      extra || {}
    )
  );
}

/**
 * Every Followups row as { patient_id, followup_type, scheduled_date: "YYYY-MM-DD", ... }.
 * Text is read the way the Sheet shows it, without the apostrophe appendRow adds.
 */
function followups(code) {
  const sheet = code.tabs.Followups;
  const count = sheet.rows.length - 1;
  if (count < 1) return [];
  return sheet
    .getRange(2, 1, count, FOLLOWUP_HEADERS.length)
    .getValues()
    .map((cells) => {
      const record = {};
      FOLLOWUP_HEADERS.forEach((h, i) => {
        record[h] = typeof cells[i] === "string" ? cells[i].replace(/^'/, "") : cells[i];
      });
      record.scheduled_date = formatDay(record.scheduled_date, SA_TIME_ZONE);
      return record;
    });
}

/** [type, scheduled_date] pairs of one patient's follow-ups, in row order. */
function scheduleFor(code, patientId) {
  return followups(code)
    .filter((f) => f.patient_id === patientId)
    .map((f) => [f.followup_type, f.scheduled_date]);
}

test("schedule 1. happy path: a patient fitted 30 days ago gets all five follow-ups", () => {
  const code = setup([patient("p1", "active", "2026-11-18")]);
  const result = code.scheduleFollowups();

  assert.equal(result.ok, true);
  assert.equal(result.created, 5);
  assert.equal(result.patients_scheduled, 1);
  assert.deepEqual(scheduleFor(code, "p1"), [
    ["week_2", "2026-12-02"], // 16 days ago: still added
    ["week_6", "2026-12-30"],
    ["month_3", "2027-02-16"],
    ["month_6", "2027-05-17"],
    ["year_1", "2027-11-18"],
  ]);
  assert.equal(result.left_out_past_due, 0);

  // All five go into the Followups Table in one request.
  const updates = code.sheetsApiCalls.filter((c) => c.method === "batchUpdate");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].body.requests[0].appendCells.tableId, TABLE_ID);
  assert.equal(updates[0].body.requests[0].appendCells.rows.length, 5);

  // Each row gets its own id; the contact columns stay blank.
  const rows = followups(code);
  assert.equal(new Set(rows.map((r) => r.followup_id)).size, 5);
  rows.forEach((r) => {
    assert.match(r.followup_id, /^uuid-/);
    assert.equal(r.contact_successful, "");
    assert.equal(r.contact_attempted_date, "");
    assert.equal(r.completed_at, "");
    assert.equal(r.completed_by, "");
  });
  assert.doesNotThrow(() => code.endExecution());
});

test("schedule 2. idempotent: a second run straight after adds nothing", () => {
  const code = setup([
    patient("p1", "active", "2026-11-18"),
    patient("p2", "active", "2026-12-01"),
  ]);
  assert.equal(code.scheduleFollowups().created, 10);
  const second = code.scheduleFollowups();
  assert.equal(second.ok, true);
  assert.equal(second.created, 0);
  assert.equal(second.patients_scheduled, 0);
  assert.equal(code.tabs.Followups.rows.length, 11);
  // Nothing new to write, so the second run sends no write to the Table.
  assert.equal(code.sheetsApiCalls.filter((c) => c.method === "batchUpdate").length, 1);
});

test("schedule 3. an inactive patient is skipped", () => {
  const code = setup([patient("p1", "inactive", "2026-10-19")]);
  const result = code.scheduleFollowups();
  assert.equal(result.created, 0);
  assert.equal(result.patients_skipped, 1);
  assert.deepEqual({ ...result.skipped_reasons }, { inactive: 1 });
  assert.equal(code.tabs.Followups.rows.length, 1);
});

test("schedule 4. a deceased patient is skipped, and so are lost and blank statuses", () => {
  const code = setup([
    patient("p1", "deceased", "2026-10-19"),
    patient("p2", "lost_to_follow_up", "2026-10-19"),
    patient("p3", "", "2026-10-19"),
  ]);
  const result = code.scheduleFollowups();
  assert.equal(result.created, 0);
  assert.equal(result.patients_skipped, 3);
  assert.deepEqual(
    { ...result.skipped_reasons },
    { deceased: 1, lost_to_follow_up: 1, "no status": 1 }
  );
  assert.equal(scheduleFor(code, "p1").length, 0);
});

test("schedule 5. a blank or unreadable fitting_date is skipped and named in the Audit Log", () => {
  const code = setup([
    patient("p1", "active", ""),
    // Text like this could be 1 November or 11 January, so it is not guessed.
    patient("p2", "active", "01/11/2026"),
    patient("p3", "Active ", "2026-12-01"), // capitals and spaces are tidied
  ]);
  const result = code.scheduleFollowups();
  assert.equal(result.created, 5);
  assert.equal(result.patients_scheduled, 1);
  assert.equal(result.patients_skipped, 2);
  assert.deepEqual(
    { ...result.skipped_reasons },
    { "missing fitting_date": 1, "unreadable fitting_date": 1 }
  );
  assert.equal(scheduleFor(code, "p3").length, 5);
  const details = code.tabs["Audit Log"].rows[1][5];
  assert.match(details, /missing fitting_date/);
  assert.match(details, /unreadable fitting_date/);
});

test("schedule 6. a patient who has week_2 and week_6 gets only the other three", () => {
  const code = setup(
    [patient("p1", "active", "2026-10-19")],
    [
      followupRow("f1", "p1", "week_2", "2026-11-02"),
      // A logged call counts too, even with a different date or a result.
      followupRow("f2", "p1", "Week_6 ", "2026-12-05"),
      followupRow("f3", "p1", "ad_hoc", "2026-11-20"),
    ]
  );
  code.tabs.Followups.rows[2][5] = "no";
  const result = code.scheduleFollowups();
  assert.equal(result.created, 3);
  assert.deepEqual(scheduleFor(code, "p1").slice(3), [
    ["month_3", "2027-01-17"],
    ["month_6", "2027-04-17"],
    ["year_1", "2027-10-19"],
  ]);
});

test("schedule 7. dates: fitted 2026-01-15 gives week_2 2026-01-29 and month_3 2026-04-15", () => {
  const code = setup(
    [
      patient("p1", "active", "2026-01-15"),
      // Text written as YYYY-MM-DD works too, and a leap year is counted right.
      ["p2", "DEMO p2", "active", "2027-12-31"],
    ],
    [],
    // Run on the fitting day itself, so no follow-up is past due yet.
    { now: new Date("2026-01-15T06:15:00+02:00") }
  );
  code.scheduleFollowups();
  const p1 = Object.fromEntries(scheduleFor(code, "p1"));
  assert.equal(p1.week_2, "2026-01-29");
  assert.equal(p1.week_6, "2026-02-26");
  assert.equal(p1.month_3, "2026-04-15");
  assert.equal(p1.month_6, "2026-07-14");
  assert.equal(p1.year_1, "2027-01-15");
  const p2 = Object.fromEntries(scheduleFor(code, "p2"));
  assert.equal(p2.month_3, "2028-03-30"); // 2028 has a 29 February
  assert.equal(p2.year_1, "2028-12-30");
});

test("schedule 8. one schedule_run row in the Audit Log, with the right counts", () => {
  const code = setup(
    [
      patient("p1", "active", "2026-11-18"), // gets 5
      patient("p2", "active", "2026-11-01"), // has week_2 already: gets 4
      patient("p3", "inactive", "2026-10-19"),
      patient("p4", "deceased", "2026-10-19"),
      patient("p5", "active", ""),
    ],
    [followupRow("f1", "p2", "week_2", "2026-11-15")]
  );
  const result = code.scheduleFollowups();
  const audit = code.tabs["Audit Log"].rows;
  assert.equal(audit.length, 2);
  const [timestamp, email, action, patientId, tab, details] = audit[1];
  assert.equal(timestamp.toISOString(), NOW.toISOString()); // a real date and time
  assert.equal(email, "'owner@example.com");
  assert.equal(action, "'schedule_run");
  assert.equal(patientId, "");
  assert.equal(tab, "'Followups");
  assert.equal(
    details,
    "'scheduleFollowups (Demo Clinic): scheduled 9 new follow-ups for 2 patients, " +
      "skipped 3 patients (1 deceased, 1 inactive, 1 missing fitting_date)"
  );
  assert.equal(result.details, details.slice(1));
});

test("schedule 9. a run with nothing to do still writes its Audit Log row", () => {
  const code = setup([]);
  const result = code.scheduleFollowups();
  assert.equal(result.created, 0);
  assert.equal(
    code.tabs["Audit Log"].rows[1][5],
    "'scheduleFollowups (Demo Clinic): scheduled 0 new follow-ups for 0 patients, skipped 0 patients"
  );
});

test("schedule 10. a run that finds another run busy writes nothing", () => {
  const code = setup([patient("p1", "active", "2026-10-19")], [], { lockBusy: true });
  const result = code.scheduleFollowups();
  assert.equal(result.ok, false);
  assert.match(result.error, /Another scheduling run/);
  assert.equal(code.tabs.Followups.rows.length, 1);
  assert.equal(code.tabs["Audit Log"].rows.length, 1);
});

test("schedule 11. the lock is let go after a run, even one that fails", () => {
  const code = setup([patient("p1", "active", "2026-10-19")]);
  code.scheduleFollowups();
  assert.equal(code.lock.held, false);

  delete code.tabs["Audit Log"]; // the run now fails at the Audit Log step
  assert.throws(() => code.scheduleFollowups(), /Tab "Audit Log" was not found/);
  assert.equal(code.lock.held, false);
});

test("schedule 12. a tab that is not a Table gets the rows with appendRow", () => {
  const code = setup([patient("p1", "active", "2026-11-18")], [], { tables: {} });
  assert.equal(code.scheduleFollowups().created, 5);
  assert.equal(code.sheetsApiCalls.filter((c) => c.method === "batchUpdate").length, 0);
  assert.equal(scheduleFor(code, "p1")[0][1], "2026-12-02");
});

test("schedule 13. installing the trigger replaces an old one and leaves other triggers", () => {
  const code = setup([], [], {
    triggers: [
      { handler: "scheduleFollowups", type: "CLOCK" },
      { handler: "someOtherJob", type: "CLOCK" },
    ],
  });
  const result = code.installDailyScheduleTrigger();
  assert.equal(result.ok, true);
  assert.equal(result.removed, 1);
  assert.match(result.message, /between 6:00 and 7:00 \(Africa\/Johannesburg\)/);

  const ours = code.triggers.filter((t) => t.handler === "scheduleFollowups");
  assert.equal(ours.length, 1);
  assert.deepEqual(
    { ...ours[0].schedule },
    { everyDays: 1, atHour: 6, timeZone: "Africa/Johannesburg" }
  );
  assert.equal(code.triggers.filter((t) => t.handler === "someOtherJob").length, 1);

  code.installDailyScheduleTrigger(); // pressing it twice still leaves one
  assert.equal(code.triggers.filter((t) => t.handler === "scheduleFollowups").length, 1);
});

test("schedule 14. removing the trigger deletes only the daily scheduling trigger", () => {
  const code = setup([], [], {
    triggers: [
      { handler: "scheduleFollowups", type: "CLOCK" },
      { handler: "someOtherJob", type: "CLOCK" },
    ],
  });
  assert.equal(code.removeDailyScheduleTrigger().removed, 1);
  assert.deepEqual(
    code.triggers.map((t) => t.handler),
    ["someOtherJob"]
  );
  const again = code.removeDailyScheduleTrigger();
  assert.equal(again.removed, 0);
  assert.match(again.message, /no daily scheduleFollowups trigger/);
});

test("schedule 15. every standard follow-up type is one the Followups dropdown allows", () => {
  const code = setup([]);
  // Both lists are consts inside Code.gs, so they are read from inside it.
  const types = JSON.parse(vm.runInContext("JSON.stringify(STANDARD_FOLLOWUPS)", code)).map(
    (s) => s.type
  );
  const allowed = JSON.parse(
    vm.runInContext("JSON.stringify(FOLLOWUP_CHOICES.followup_type)", code)
  );
  assert.deepEqual(types, ["week_2", "week_6", "month_3", "month_6", "year_1"]);
  types.forEach((type) => assert.ok(allowed.includes(type), type));
});

test("schedule 16. a follow-up more than 30 days past due is left out", () => {
  // Today is 2026-12-18, so the oldest date still added is 2026-11-18.
  const code = setup([
    patient("p1", "active", "2026-11-04"), // week_2 2026-11-18: exactly 30 days ago, added
    patient("p2", "active", "2026-11-03"), // week_2 2026-11-17: 31 days ago, left out
    patient("p3", "active", "2026-10-19"), // fitted 60 days ago: week_2 left out, week_6 added
  ]);
  const result = code.scheduleFollowups();
  assert.equal(scheduleFor(code, "p1")[0][0], "week_2");
  assert.deepEqual(
    scheduleFor(code, "p2").map((pair) => pair[0]),
    ["week_6", "month_3", "month_6", "year_1"]
  );
  assert.deepEqual(scheduleFor(code, "p3")[0], ["week_6", "2026-11-30"]);
  assert.equal(result.created, 13);
  assert.equal(result.left_out_past_due, 2);
  assert.equal(result.patients_scheduled, 3);
});

test("schedule 17. a patient whose missing follow-ups are all long past gets none", () => {
  const code = setup([
    patient("p1", "active", "2025-06-01"), // year_1 was 2026-06-01: all five left out
    patient("p2", "active", "2026-12-01"),
  ]);
  const result = code.scheduleFollowups();
  assert.equal(scheduleFor(code, "p1").length, 0);
  assert.equal(result.created, 5);
  assert.equal(result.patients_scheduled, 1); // p1 is neither scheduled nor skipped
  assert.equal(result.patients_skipped, 0);
  assert.equal(result.left_out_past_due, 5);
  assert.equal(
    code.tabs["Audit Log"].rows[1][5],
    "'scheduleFollowups (Demo Clinic): scheduled 5 new follow-ups for 1 patients, " +
      "skipped 0 patients, left out 5 follow-ups more than 30 days past due"
  );
});

test("schedule 18. the 30-day rule applies on every run, not only the first", () => {
  const code = setup([patient("p1", "active", "2026-10-19")]);
  assert.equal(code.scheduleFollowups().created, 4);
  // A later run still leaves week_2 out, and says so again.
  const second = code.scheduleFollowups();
  assert.equal(second.created, 0);
  assert.equal(second.left_out_past_due, 1);
  assert.equal(scheduleFor(code, "p1").length, 4);
});
