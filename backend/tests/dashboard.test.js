/**
 * Offline tests for the dashboard numbers in backend/Code.gs.
 *
 * Run from the repo folder:   npm test
 * Needs Node.js 18 or newer. No Google account or internet needed.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("./fixtures/demo-clinic-2026-12-17.json");
const { loadCode, sheetDateCell } = require("./load-code");

// Every test pretends "now" is 17 Dec 2026 at 10:00 in South Africa.
const NOW = new Date("2026-12-17T10:00:00+02:00");
const TODAY = "2026-12-17";

const PATIENT_HEADERS = [
  "patient_id",
  "full_name",
  "primary_phone",
  "status",
  "assigned_practitioner",
];
const FOLLOWUP_HEADERS = [
  "followup_id",
  "patient_id",
  "scheduled_date",
  "followup_type",
  "contact_attempted_date",
  "contact_successful",
];

/** The calendar date that is `days` days after today (negative = before). */
function daysFromToday(days) {
  const d = new Date(TODAY + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * A follow-up row with scheduled_date `days` from today, stored as a date cell.
 * Rows with the same patient, type and scheduled date are one planned contact
 * (see buildDashboard_), so tests that need separate contacts on the same day
 * give each one its own `type`.
 */
function followup(id, patientId, days, successful, attemptedDays, type) {
  return [
    id,
    patientId,
    sheetDateCell(daysFromToday(days)),
    type || "week_2",
    attemptedDays === undefined ? "" : sheetDateCell(daysFromToday(attemptedDays)),
    successful || "",
  ];
}

/** Loads Code.gs with these rows and returns getDashboardData()'s answer. */
function dashboardFor(patientRows, followupRows, extra) {
  const code = loadCode(
    Object.assign(
      {
        now: NOW,
        tabs: {
          Patients: [PATIENT_HEADERS].concat(patientRows),
          Followups: [FOLLOWUP_HEADERS].concat(followupRows),
          "Audit Log": [
            ["timestamp", "user_email", "action", "patient_id", "tab_affected", "details"],
          ],
        },
      },
      extra || {}
    )
  );
  // JSON round trip turns the answer into plain Node objects for comparing.
  return JSON.parse(JSON.stringify(code.getDashboardData()));
}

test("1. empty tabs: zero counts, no success rate, empty table", () => {
  const data = dashboardFor([], []);
  assert.equal(data.ok, true);
  assert.equal(data.total_active_patients, 0);
  assert.equal(data.due_soon, 0);
  assert.equal(data.recently_due, 0);
  assert.equal(data.overdue_count, 0);
  assert.equal(data.critical_count, 0);
  assert.equal(data.contact_success_rate_30d, null);
  assert.deepEqual(data.overdue_patients, []);
  assert.equal(data.generated_at, NOW.toISOString());
});

test("2. a mix of due soon, recently due, overdue, critical and completed follow-ups", () => {
  const patients = [
    ["p1", "Alice", "0820000001", "active", "Dr A"],
    ["p2", "Bongi", "0820000002", "active", "Dr B"],
    ["p3", "Chris", "0820000003", "active", "Dr A"],
  ];
  const followups = [
    followup("f1", "p1", 0, ""), // due today: due soon
    followup("f2", "p1", 5, "no", -1), // in 5 days, tried yesterday, no answer: due soon
    followup("f3", "p2", 7, ""), // in 7 days: due soon (last day of the window)
    followup("f4", "p2", 8, ""), // in 8 days: not yet
    followup("f5", "p1", -3, ""), // 3 days late: recently due
    followup("f6", "p2", -10, "partial", -9), // 10 days late, partial contact: overdue
    followup("f7", "p1", -30, ""), // 30 days late: critical
    followup("f8", "p3", -40, "yes", -39), // done: never counted
    followup("f9", "p1", 3, "yes", 0), // done early: not due soon
  ];
  const data = dashboardFor(patients, followups);
  assert.equal(data.total_active_patients, 3);
  assert.equal(data.due_soon, 3);
  assert.equal(data.recently_due, 1);
  assert.equal(data.overdue_count, 2, "overdue includes the critical one");
  assert.equal(data.critical_count, 1);
  assert.deepEqual(
    data.overdue_patients.map((r) => [r.patient_id, r.days_overdue, r.tier]),
    [
      ["p1", 30, "critical"],
      ["p2", 10, "overdue"],
    ]
  );
  assert.deepEqual(data.overdue_patients[1], {
    patient_id: "p2",
    full_name: "Bongi",
    primary_phone: "0820000002",
    assigned_practitioner: "Dr B",
    followup_type: "week_2",
    scheduled_date: daysFromToday(-10),
    days_overdue: 10,
    tier: "overdue",
  });
});

test("3. day boundaries: 7 days late is not overdue, 8 is; 21 is overdue, 22 is critical", () => {
  const patients = [["p1", "Alice", "0820000001", "active", "Dr A"]];
  const followups = [
    followup("a", "p1", -7, ""),
    followup("b", "p1", -8, ""),
    followup("c", "p1", -21, ""),
    followup("d", "p1", -22, ""),
  ];
  const data = dashboardFor(patients, followups);
  assert.equal(data.overdue_count, 3);
  assert.equal(data.critical_count, 1);
  assert.deepEqual(
    data.overdue_patients.map((r) => [r.days_overdue, r.tier]),
    [
      [22, "critical"],
      [21, "overdue"],
      [8, "overdue"],
    ]
  );
});

test("4. 30-day success rate: 30 days ago counts, 31 days ago does not", () => {
  const followups = [
    followup("a", "p1", -30, "yes", -30), // attempted exactly 30 days ago: in
    followup("b", "p1", -31, "yes", -31), // 31 days ago: out
    followup("c", "p1", -2, "no", -2), // in, not successful
    followup("d", "p1", -1, "partial", 0), // today, partial is not a success
  ];
  const data = dashboardFor([], followups);
  // 1 success out of 3 attempts = 33.3%, rounded to 33.
  assert.equal(data.contact_success_rate_30d, 33);

  const onlyOld = dashboardFor([], [followup("b", "p1", -31, "yes", -31)]);
  assert.equal(onlyOld.contact_success_rate_30d, null, "no attempts in 30 days gives null");

  const allGood = dashboardFor([], [followup("a", "p1", -30, "yes", -30)]);
  assert.equal(allGood.contact_success_rate_30d, 100);
});

test("5. overdue table is sorted most overdue first and stops at 50 rows", () => {
  const patients = [];
  const followups = [];
  // 60 overdue follow-ups, added in a shuffled order, 9 to 68 days late.
  for (let i = 0; i < 60; i++) {
    const daysLate = 9 + ((i * 37) % 60);
    patients.push(["p" + i, "Patient " + i, "08200000" + i, "active", "Dr A"]);
    followups.push(followup("f" + i, "p" + i, -daysLate, ""));
  }
  const data = dashboardFor(patients, followups);
  assert.equal(data.overdue_count, 60, "the count is not capped");
  assert.equal(data.overdue_patients.length, 50);
  assert.equal(data.overdue_patients[0].days_overdue, 68);
  assert.equal(data.overdue_patients[49].days_overdue, 19);
  for (let i = 1; i < data.overdue_patients.length; i++) {
    assert.ok(
      data.overdue_patients[i - 1].days_overdue >= data.overdue_patients[i].days_overdue,
      "row " + i + " is out of order"
    );
  }
});

test("6. dates: text, text with an apostrophe, and date cells all read as the same day", () => {
  const code = loadCode({ now: NOW });
  const tz = "Africa/Johannesburg";
  // DEMO Thandi Mokoena's fitting_date in the seeded Patients tab is the text 2025-07-10.
  const fromText = code.toDayNumber_("2025-07-10", tz);
  assert.equal(code.dayNumberToText_(fromText), "2025-07-10");
  assert.equal(code.toDayNumber_("'2025-07-10", tz), fromText);
  assert.equal(code.toDayNumber_(" 2025-07-10 ", tz), fromText);
  assert.equal(code.toDayNumber_(sheetDateCell("2025-07-10"), tz), fromText);
  // A date cell from a spreadsheet set to UTC is midnight UTC instead.
  assert.equal(code.toDayNumber_(new Date("2025-07-10T00:00:00Z"), "Etc/UTC"), fromText);
  // Other written dates fall back to JavaScript's own reading.
  assert.equal(code.toDayNumber_("10 July 2025", tz), fromText);
  // Blanks and nonsense are skipped.
  assert.equal(code.toDayNumber_("", tz), null);
  assert.equal(code.toDayNumber_(null, tz), null);
  assert.equal(code.toDayNumber_("not a date", tz), null);
});

test("7. late at night in South Africa still counts as the South African date", () => {
  // 00:30 on 18 Dec in Johannesburg is still 22:30 on 17 Dec in UTC time.
  // If the code used the UTC date, a follow-up would turn overdue two hours
  // late. These checks prove it uses the South African date.
  const patients = [["p1", "Alice", "0820000001", "active", "Dr A"]];
  const rows = [followup("a", "p1", -7, "")]; // 10 Dec
  const lateEvening = dashboardFor(patients, rows, { now: new Date("2026-12-17T23:30:00+02:00") });
  assert.equal(lateEvening.overdue_count, 0, "on the 17th, 10 Dec is 7 days late");
  const justAfterMidnight = dashboardFor(patients, rows, {
    now: new Date("2026-12-18T00:30:00+02:00"),
  });
  assert.equal(justAfterMidnight.overdue_count, 1, "on the 18th, 10 Dec is 8 days late");
});

test("8. rows: blank rows skipped, headers trimmed, status ignores capitals and spaces", () => {
  const code = loadCode({
    now: NOW,
    tabs: {
      Patients: [
        [" patient_id ", "full_name", "status"],
        ["p1", "Alice", "active"],
        ["", "", ""],
        ["p2", "Bongi", "Active "],
      ],
    },
  });
  const rows = code.getRowsAsObjects_(code.tabs.Patients);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].patient_id, "p1");

  const data = dashboardFor(
    [["p1", "Alice", "0820000001", " Active", "Dr A"]],
    [followup("a", "p1", -9, "")]
  );
  assert.equal(data.total_active_patients, 1);
  assert.equal(data.overdue_count, 1);
});

test("9. only active patients' follow-ups reach the queues and the table", () => {
  const patients = [
    ["p1", "Alice", "0820000001", "active", "Dr A"],
    ["p2", "Bongi", "0820000002", "deceased", "Dr B"],
    ["p3", "Chris", "0820000003", "inactive", "Dr A"],
    ["p4", "Dineo", "0820000004", "lost_to_follow_up", "Dr B"],
    ["p5", "Eli", "0820000005", "", "Dr A"],
  ];
  const followups = [];
  ["p1", "p2", "p3", "p4", "p5", "ghost"].forEach((id) => {
    followups.push(followup(id + "-due", id, 2, "")); // due soon
    followups.push(followup(id + "-recent", id, -4, "no", -1)); // recently due, tried yesterday
    followups.push(followup(id + "-late", id, -10, "")); // overdue
    followups.push(followup(id + "-old", id, -40, "no", -2)); // critical, tried 2 days ago
  });
  const data = dashboardFor(patients, followups);
  assert.equal(data.total_active_patients, 1);
  assert.equal(data.due_soon, 1, "only Alice's");
  assert.equal(data.recently_due, 1, "only Alice's");
  assert.equal(data.overdue_count, 2, "only Alice's two");
  assert.equal(data.critical_count, 1);
  assert.deepEqual(
    data.overdue_patients.map((r) => r.full_name),
    ["Alice", "Alice"],
    "no deceased, inactive, lost, blank-status or unknown patient in the table"
  );
  // The success rate still counts all 12 attempts made in the last 30 days
  // (two for each of the six patient ids), none of them successful.
  assert.equal(data.contact_success_rate_30d, 0);
});

test("10. seeded Demo Clinic data on 17 Dec 2026 gives the expected numbers", () => {
  const followups = fixture.Followups.map((row, i) => {
    if (i === 0) return row;
    const copy = row.slice();
    copy[2] = copy[2] ? sheetDateCell(copy[2]) : ""; // scheduled_date
    copy[4] = copy[4] ? sheetDateCell(copy[4]) : ""; // contact_attempted_date
    return copy;
  });
  const code = loadCode({ now: NOW, tabs: { Patients: fixture.Patients, Followups: followups } });
  const data = JSON.parse(JSON.stringify(code.getDashboardData()));
  assert.equal(data.total_active_patients, 11);
  assert.equal(data.due_soon, 1);
  // DEMO Themba Nkosi's week 2 follow-up, scheduled 14 Dec, no attempt yet.
  assert.equal(data.recently_due, 1);
  assert.equal(data.overdue_count, 6);
  assert.equal(data.critical_count, 6);
  assert.equal(data.contact_success_rate_30d, 100);
  assert.deepEqual(
    data.overdue_patients.map((r) => [
      r.full_name,
      r.followup_type,
      r.scheduled_date,
      r.days_overdue,
    ]),
    [
      ["DEMO Johannes van Wyk", "month_3", "2025-12-21", 361],
      ["DEMO Fatima Patel", "month_3", "2026-03-03", 289],
      ["DEMO Pieter Botha", "week_6", "2026-07-13", 157],
      ["DEMO Pieter Botha", "month_3", "2026-08-30", 109],
      ["DEMO Ayanda Mthembu", "week_6", "2026-11-09", 38],
      ["DEMO Lindiwe Khumalo", "month_3", "2026-11-10", 37],
    ]
  );
});

test("11. the dashboard answer is JSON, and a missing tab gives a clear error", () => {
  const code = loadCode({
    now: NOW,
    tabs: { Patients: [PATIENT_HEADERS], Followups: [FOLLOWUP_HEADERS] },
  });
  // doGet now always refuses (see auth.test.js), so wrap the data the same
  // way handleRequest_ and doPost do.
  const output = code.jsonOutput_(code.getDashboardData());
  assert.equal(output.mimeType, "application/json");
  const body = JSON.parse(output.getContent());
  assert.equal(body.ok, true);
  assert.equal(body.overdue_count, 0);

  const broken = loadCode({ now: NOW, tabs: { Patients: [PATIENT_HEADERS] } });
  const errorBody = JSON.parse(broken.jsonOutput_(broken.getDashboardData()).getContent());
  assert.deepEqual(errorBody, {
    ok: false,
    error: 'Tab "Followups" was not found in the spreadsheet.',
  });
});

test("12. addPatient still writes by header name after the refactor", () => {
  const code = loadCode({
    now: NOW,
    tabs: {
      Patients: [["patient_id", "full_name", "primary_phone", "created_by"]],
      "Audit Log": [["timestamp", "user_email", "action", "patient_id", "tab_affected", "details"]],
    },
  });
  const result = code.addPatient({ full_name: "TEST Person", primary_phone: "0820000000" });
  assert.equal(result.ok, true);
  const row = code.tabs.Patients.rows[1];
  assert.equal(row[1], "'TEST Person");
  assert.equal(row[2], "'0820000000");
  assert.equal(row[3], "'owner@example.com");
  assert.equal(code.tabs["Audit Log"].rows.length, 2);
});

test("13. recently due: 1 and 7 days late count, 0 and 8 days late do not", () => {
  const patients = [["p1", "Alice", "0820000001", "active", "Dr A"]];
  const followups = [
    followup("today", "p1", 0, ""), // due today: due soon, not recently due
    followup("one", "p1", -1, ""), // 1 day late: recently due
    followup("seven", "p1", -7, ""), // 7 days late: recently due (last day)
    followup("eight", "p1", -8, ""), // 8 days late: overdue instead
  ];
  const data = dashboardFor(patients, followups);
  assert.equal(data.recently_due, 2);
  assert.equal(data.due_soon, 1, "only the one due today");
  assert.equal(data.overdue_count, 1, "only the one 8 days late");
  assert.deepEqual(
    data.overdue_patients.map((r) => r.days_overdue),
    [8],
    "recently due follow-ups are not added to the overdue table"
  );
});

test("14. recently due ignores successful follow-ups but counts no and partial", () => {
  // Five separate planned contacts, all 3 days late. Each has its own type,
  // because rows with the same patient, type and date are one planned contact.
  const patients = [["p1", "Alice", "0820000001", "active", "Dr A"]];
  const followups = [
    followup("done", "p1", -3, "yes", -2, "week_2"), // reached: not counted
    followup("done-caps", "p1", -3, " Yes ", -2, "week_6"), // capitals and spaces ignored
    followup("no", "p1", -3, "no", -2, "month_3"), // tried, no answer: still open
    followup("partial", "p1", -3, "partial", -2, "month_6"), // spoke to family only: still open
    followup("blank", "p1", -3, "", undefined, "year_1"), // not tried yet: still open
  ];
  const data = dashboardFor(patients, followups);
  assert.equal(data.recently_due, 3);
  assert.deepEqual(data.recently_due_patients.map((r) => r.followup_type).sort(), [
    "month_3",
    "month_6",
    "year_1",
  ]);
});

test("15. every open follow-up from today to 30 days late lands on exactly one tile", () => {
  // Due soon, recently due and overdue must sit side by side with no gap and
  // no overlap. This fails if RECENTLY_DUE_LOOKBACK_DAYS and
  // OVERDUE_AFTER_DAYS are ever changed so that they no longer match.
  const patients = [["p1", "Alice", "0820000001", "active", "Dr A"]];
  for (let daysLate = 0; daysLate <= 30; daysLate++) {
    const data = dashboardFor(patients, [followup("f", "p1", -daysLate, "")]);
    const tiles = data.due_soon + data.recently_due + data.overdue_count;
    assert.equal(tiles, 1, daysLate + " days late shows on " + tiles + " tiles");
  }
});

test("16. due soon, recently due and critical lists match their counts", () => {
  const patients = [
    ["p1", "Alice", "0820000001", "active", "Dr A"],
    ["p2", "Bongi", "0820000002", "active", "Dr B"],
  ];
  const followups = [
    followup("a", "p1", 0, ""), // due today
    followup("b", "p2", 6, ""), // due in 6 days
    followup("c", "p1", -2, "no", -1), // 2 days late, tried once
    followup("d", "p2", -5, ""), // 5 days late
    followup("e", "p1", -10, ""), // overdue, not critical
    followup("f", "p2", -25, ""), // critical
    followup("g", "p1", -40, ""), // critical
  ];
  const data = dashboardFor(patients, followups);
  assert.equal(data.due_soon_patients.length, data.due_soon);
  assert.equal(data.recently_due_patients.length, data.recently_due);
  assert.equal(data.critical_patients.length, data.critical_count);
  assert.deepEqual(
    [data.due_soon, data.recently_due, data.overdue_count, data.critical_count],
    [2, 2, 3, 2]
  );

  // Soonest first, with how many days until it is due.
  assert.deepEqual(data.due_soon_patients[1], {
    patient_id: "p2",
    full_name: "Bongi",
    primary_phone: "0820000002",
    assigned_practitioner: "Dr B",
    followup_type: "week_2",
    scheduled_date: daysFromToday(6),
    days_until: 6,
  });
  assert.equal(data.due_soon_patients[0].days_until, 0);
  // Latest first, with how many days late.
  assert.deepEqual(
    data.recently_due_patients.map((r) => [r.full_name, r.days_late]),
    [
      ["Bongi", 5],
      ["Alice", 2],
    ]
  );
  // The critical list is the critical part of the overdue list, in the same order.
  assert.deepEqual(
    data.critical_patients,
    data.overdue_patients.filter((r) => r.tier === "critical")
  );
  assert.deepEqual(
    data.critical_patients.map((r) => r.days_overdue),
    [40, 25]
  );
});

test("17. the lists leave out follow-ups for patients who are not active", () => {
  const patients = [
    ["p1", "Alice", "0820000001", "active", "Dr A"],
    ["p2", "Bongi", "0820000002", "deceased", "Dr B"],
    ["p3", "Chris", "0820000003", "lost_to_follow_up", "Dr A"],
  ];
  const followups = [];
  ["p1", "p2", "p3"].forEach((id) => {
    followups.push(followup(id + "-soon", id, 3, ""));
    followups.push(followup(id + "-recent", id, -3, ""));
    followups.push(followup(id + "-critical", id, -30, ""));
  });
  followups.push(followup("ghost", "no-such-patient", -3, ""));
  const data = dashboardFor(patients, followups);
  [
    data.due_soon_patients,
    data.recently_due_patients,
    data.overdue_patients,
    data.critical_patients,
  ].forEach((list) => {
    assert.deepEqual(
      list.map((r) => r.patient_id),
      ["p1"]
    );
  });
});

test("18. each list stops at 50 rows while its count keeps going", () => {
  const patients = [];
  const followups = [];
  for (let i = 0; i < 60; i++) {
    patients.push(["p" + i, "Patient " + String(i).padStart(2, "0"), "08200000" + i, "active", ""]);
    followups.push(followup("s" + i, "p" + i, i % 8, "", undefined, "week_2"));
    followups.push(followup("r" + i, "p" + i, -1 - (i % 7), "", undefined, "week_6"));
  }
  const data = dashboardFor(patients, followups);
  assert.equal(data.due_soon, 60);
  assert.equal(data.due_soon_patients.length, 50);
  assert.equal(data.recently_due, 60);
  assert.equal(data.recently_due_patients.length, 50);
  assert.equal(data.due_soon_patients[0].days_until, 0);
  assert.equal(data.recently_due_patients[0].days_late, 7);
});

test("19. rows for the same planned contact count once, and a yes row closes it", () => {
  const patients = [["p1", "Alice", "0820000001", "active", "Dr A"]];
  const followups = [
    // Planned week 2 contact, 10 days late, then a successful call logged
    // later as its own row (what the Called button does): closed.
    followup("plan-a", "p1", -10, "", undefined, "week_2"),
    followup("call-a", "p1", -10, "yes", 0, "week_2"),
    // Planned week 6 contact, 12 days late, two calls with no answer: open,
    // and on the overdue list once.
    followup("plan-b", "p1", -12, "", undefined, "week_6"),
    followup("call-b1", "p1", -12, "no", -1, "week_6"),
    followup("call-b2", "p1", -12, "partial", 0, " WEEK_6 "), // capitals and spaces ignored
    // Two ad hoc contacts on different days are separate.
    followup("adhoc-1", "p1", -3, "", undefined, "ad_hoc"),
    followup("adhoc-2", "p1", -4, "", undefined, "ad_hoc"),
  ];
  const data = dashboardFor(patients, followups);
  assert.equal(data.overdue_count, 1);
  assert.deepEqual(
    data.overdue_patients.map((r) => [r.followup_type, r.days_overdue]),
    [["week_6", 12]]
  );
  assert.equal(data.recently_due, 2);
  // Every call still counts in the success rate: 3 calls, 1 reached.
  assert.equal(data.contact_attempts_30d, 3);
  assert.equal(data.contact_successes_30d, 1);
  assert.equal(data.contact_success_rate_30d, 33);
});

test("20. the contact table: overdue rows then recently due rows stay most late first, and Called works on both", () => {
  // The dashboard page (app.js contactTableRows) shows overdue_patients and
  // then recently_due_patients in one table, and its Called and Attempted
  // buttons send each row's patient_id, followup_type and scheduled_date.
  // This checks the backend answer gives the page what that needs.
  const patients = [
    ["p1", "Alice", "0820000001", "active", "Dr A"],
    ["p2", "Bongi", "0820000002", "active", "Dr B"],
  ];
  const followups = [
    followup("a", "p1", -8, "", undefined, "week_6"), // 8 days late: overdue, the least late
    followup("b", "p2", -30, "", undefined, "month_3"), // critical
    followup("c", "p2", -7, "", undefined, "week_2"), // 7 days late: recently due, the most late
    followup("d", "p1", -1, "", undefined, "week_2"), // 1 day late: recently due
  ];
  const data = dashboardFor(patients, followups);
  const table = data.overdue_patients
    .map((r) => [r.full_name, r.days_overdue])
    .concat(data.recently_due_patients.map((r) => [r.full_name, r.days_late]));
  assert.deepEqual(table, [
    ["Bongi", 30],
    ["Alice", 8],
    ["Bongi", 7],
    ["Alice", 1],
  ]);
  assert.deepEqual(data.recently_due_patients[0], {
    patient_id: "p2",
    full_name: "Bongi",
    primary_phone: "0820000002",
    assigned_practitioner: "Dr B",
    followup_type: "week_2",
    scheduled_date: daysFromToday(-7),
    days_late: 7,
  });

  // Pressing Called on Bongi's recently due row saves a "yes" row with the
  // same patient, type and scheduled date. That closes it: the Recently due
  // count drops and the overdue numbers stay the same.
  const afterCall = dashboardFor(
    patients,
    followups.concat([followup("call", "p2", -7, "yes", 0, "week_2")])
  );
  assert.equal(data.recently_due, 2);
  assert.equal(afterCall.recently_due, 1);
  assert.deepEqual(
    afterCall.recently_due_patients.map((r) => r.full_name),
    ["Alice"]
  );
  assert.equal(afterCall.overdue_count, data.overdue_count);
});

test("21. a call logged before the due date: Yes closes the follow-up for good, and counts once in the success rate", () => {
  // The contact table now also lists due soon follow-ups, so the Called
  // button can be pressed before a follow-up's date. The button sends the
  // row's patient_id, followup_type and scheduled_date, the same as for a
  // late row. This checks the due soon list gives the page those fields, and
  // that an early "yes" closes the follow-up so it never turns late.
  const patients = [["p1", "Alice", "0820000001", "active", "Dr A"]];
  const planned = [followup("plan", "p1", 3, "", undefined, "week_2")]; // due in 3 days
  const earlyYes = planned.concat([followup("call", "p1", 3, "yes", 0, "week_2")]); // called today

  const before = dashboardFor(patients, planned);
  assert.equal(before.due_soon, 1);
  assert.deepEqual(before.due_soon_patients[0], {
    patient_id: "p1",
    full_name: "Alice",
    primary_phone: "0820000001",
    assigned_practitioner: "Dr A",
    followup_type: "week_2",
    scheduled_date: daysFromToday(3),
    days_until: 3,
  });

  // Straight after the call: off the Due tile, and the call counts in the
  // success rate like any other call (1 call, 1 reached).
  const after = dashboardFor(patients, earlyYes);
  assert.equal(after.due_soon, 0);
  assert.equal(after.contact_attempts_30d, 1);
  assert.equal(after.contact_successes_30d, 1);
  assert.equal(after.contact_success_rate_30d, 100);

  // Ten days on (the follow-up would be 7 days late): never called, it is
  // recently due; called early with "yes", it shows nowhere.
  const tenDaysLater = { now: new Date("2026-12-27T10:00:00+02:00") };
  const neverCalled = dashboardFor(patients, planned, tenDaysLater);
  assert.equal(neverCalled.recently_due, 1);
  const calledEarly = dashboardFor(patients, earlyYes, tenDaysLater);
  assert.equal(calledEarly.due_soon + calledEarly.recently_due + calledEarly.overdue_count, 0);
});

// ---------------------------------------------------------------------------
// all_active_patients: the list behind the "Total active patients" tile
// ---------------------------------------------------------------------------
test("22. all active patients: sorted A to Z ignoring capitals, same names by id", () => {
  const data = dashboardFor(
    [
      ["p3", "Thabo Mokoena", "0820000003", "active", "Dr B"],
      ["p1", "johannes van Wyk", "0820000001", "active", "Dr A"],
      ["p4", "Alice Adams", "0820000004", "active", "Dr A"],
      ["p2", "Alice Adams", "0820000002", "active", ""],
    ],
    []
  );
  assert.deepEqual(
    data.all_active_patients.map((p) => [p.full_name, p.patient_id]),
    [
      ["Alice Adams", "p2"],
      ["Alice Adams", "p4"],
      ["johannes van Wyk", "p1"],
      ["Thabo Mokoena", "p3"],
    ]
  );
});

test("23. all active patients: only status active, including patients with no follow-up at all", () => {
  const data = dashboardFor(
    [
      ["p1", "Alice", "0820000001", "active", "Dr A"],
      ["p2", "Bongi", "0820000002", "inactive", "Dr A"],
      ["p3", "Cebo", "0820000003", "deceased", "Dr A"],
      ["p4", "Dineo", "0820000004", "lost_to_follow_up", "Dr A"],
      ["p5", "Emma", "0820000005", "", "Dr A"],
      ["p6", "Fikile", "0820000006", " Active ", "Dr B"],
    ],
    // Only Alice has a follow-up. Fikile has none and must still be listed:
    // finding a patient who is NOT on any queue is the point of this list.
    [followup("a", "p1", -9, "")]
  );
  assert.deepEqual(
    data.all_active_patients.map((p) => p.patient_id),
    ["p1", "p6"]
  );
  // The tile's number and the list it opens always agree.
  assert.equal(data.total_active_patients, data.all_active_patients.length);
});

test("24. all active patients: each row has exactly the four fields the list shows, cleaned", () => {
  const code = loadCode({
    now: NOW,
    tabs: {
      Patients: [
        [
          "patient_id",
          "full_name",
          "primary_phone",
          "status",
          "assigned_practitioner",
          "date_of_birth",
          "physical_address",
          "amputation_cause",
        ],
        // The apostrophe keeps the leading 0 as text in the Sheet; the page
        // must get the number without it. The clinical and address columns
        // must not travel to the page.
        [
          " p1 ",
          " Alice Adams ",
          "'0820000001",
          "active",
          " Dr A ",
          "1960-01-01",
          "1 Main Rd",
          "diabetes",
        ],
      ],
      Followups: [FOLLOWUP_HEADERS],
      "Audit Log": [["timestamp", "user_email", "action", "patient_id", "tab_affected", "details"]],
    },
  });
  const data = JSON.parse(JSON.stringify(code.getDashboardData()));
  assert.deepEqual(data.all_active_patients, [
    {
      patient_id: "p1",
      full_name: "Alice Adams",
      primary_phone: "0820000001",
      assigned_practitioner: "Dr A",
    },
  ]);
});

test("25. all active patients: no cap, every active patient is listed", () => {
  const patients = [];
  for (let i = 0; i < 120; i++) {
    const n = String(i).padStart(3, "0");
    patients.push(["p" + n, "Patient " + n, "08200" + n, "active", "Dr A"]);
  }
  const data = dashboardFor(patients, []);
  assert.equal(data.all_active_patients.length, 120);
  assert.equal(data.total_active_patients, 120);
  assert.equal(data.all_active_patients[0].full_name, "Patient 000");
  assert.equal(data.all_active_patients[119].full_name, "Patient 119");
});

test("26. all active patients: empty Patients tab gives an empty list, not a missing one", () => {
  const data = dashboardFor([], []);
  assert.deepEqual(data.all_active_patients, []);
});
