/**
 * Offline tests for the Insights page numbers in backend/Code.gs
 * (getInsightsData and getInsightsDrilldown, Session 14).
 *
 * Run from the repo folder:   npm test
 * Needs Node.js 18 or newer. No Google account or internet needed.
 *
 * Every test pretends "now" is Thursday 17 Dec 2026 at 10:00 in South
 * Africa, and uses the small made-up clinic below. The comments next to
 * each row say which chart it should land in, so a failing test can be
 * checked by hand against this fixture.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const { loadCode, sheetDateCell } = require("./load-code");

const NOW = new Date("2026-12-17T10:00:00+02:00");
const CLIENT_ID = "test-client.apps.googleusercontent.com";
const NURSE = "nurse@clinic.org";

const AUDIT_HEADERS = [
  "timestamp",
  "user_email",
  "action",
  "patient_id",
  "tab_affected",
  "details",
];
const STAFF_HEADERS = ["email", "full_name", "role", "active", "added_at", "added_by"];
const PATIENT_HEADERS = [
  "patient_id",
  "full_name",
  "primary_phone",
  "status",
  "assigned_practitioner",
  "amputation_side",
  "amputation_level",
  "second_side_level",
  "amputation_cause",
];
const FOLLOWUP_HEADERS = [
  "followup_id",
  "patient_id",
  "scheduled_date",
  "followup_type",
  "contact_attempted_date",
  "contact_successful",
];
const DEVICE_HEADERS = [
  "device_id",
  "patient_id",
  "device_type",
  "side",
  "status",
  "status_reason",
  "fitted_date",
  "status_change_date",
  "created_at",
];

const TT = "Transtibial (below knee)";
const TF = "Transfemoral (above knee)";

// Five active patients and one inactive one.
const PATIENTS = [
  ["p1", "Alice Adams", "0820000001", "active", "Dr A", "Left", TT, "", "diabetes"],
  ["p2", "Bongi Dube", "0820000002", "active", "Dr B", "Bilateral", TT, TF, "vascular"],
  ["p3", "Chris Nel", "0820000003", "active", "Dr A", "Right", TT, "", "diabetes"],
  // Nothing about the amputation recorded yet: counts in all three data gaps.
  ["p4", "Dumi Zulu", "0820000004", "active", "Dr B", "Not recorded", "Not recorded", "", ""],
  // Bilateral, but the second side's level is missing: a level gap.
  ["p5", "Eve Botha", "0820000005", "active", "Dr A", "Bilateral", TF, "Not recorded", "trauma"],
  // Inactive: never in patient mix or the follow-up charts.
  ["p6", "Fana Mthembu", "0820000006", "inactive", "Dr B", "Left", TF, "", "trauma"],
];

/** A follow-up row; dates are stored as real date cells, like the live tab. */
function followup(id, patientId, scheduled, type, attempted, successful) {
  return [
    id,
    patientId,
    sheetDateCell(scheduled),
    type,
    attempted ? sheetDateCell(attempted) : "",
    successful || "",
  ];
}

const FOLLOWUPS = [
  // Open: overdue from 28 Nov, critical from 12 Dec.
  followup("f1", "p1", "2026-11-20", "week_2"),
  // One planned contact, two calls: no answer on 1 Dec, reached on 5 Dec.
  followup("f2a", "p2", "2026-11-25", "week_6", "2026-12-01", "no"),
  followup("f2b", "p2", "2026-11-25", "week_6", "2026-12-05", "yes"),
  // Due 10 Dec and reached the same day.
  followup("f3", "p3", "2026-12-10", "month_3", "2026-12-10", "yes"),
  // Inactive patient: the call counts for the success rate only.
  followup("f5", "p6", "2026-12-01", "ad_hoc", "2026-12-01", "yes"),
  // Due 1 Oct, before any range below except all time; still open, so
  // critical in every week.
  followup("f6", "p4", "2026-10-01", "month_6"),
];

/** A device row, with its dates as date cells. */
function device(id, patientId, type, side, status, reason, fitted, changed) {
  return [
    id,
    patientId,
    type,
    side,
    status,
    reason,
    sheetDateCell(fitted),
    changed ? sheetDateCell(changed) : "",
    "2026-01-01T08:00:00.000Z",
  ];
}

const DEVICES = [
  device("d1", "p1", "Prosthetic leg", "Left", "Active", "Not applicable", "2026-01-10"),
  // Replacement needed and not replaced yet: still in the field.
  device(
    "d2",
    "p2",
    "Prosthetic leg",
    "Right",
    "Replacement needed",
    "Socket no longer fits",
    "2025-06-01",
    "2026-11-20"
  ),
  // Replacement needed, and d4 (same type and side, fitted later) replaced it.
  device(
    "d3",
    "p3",
    "Prosthetic leg",
    "Right",
    "Replacement needed",
    "Damaged components",
    "2025-03-01",
    "2026-10-01"
  ),
  device("d4", "p3", "Prosthetic leg", "Right", "Active", "Not applicable", "2026-10-15"),
  device(
    "d5",
    "p6",
    "Prosthetic leg",
    "Left",
    "Abandoned",
    "Socket no longer fits",
    "2024-05-01",
    "2026-12-10"
  ),
  // Left service on 1 Jun 2026: outside the last 90 days.
  device(
    "d6",
    "p1",
    "Crutches",
    "Not applicable",
    "Decommissioned",
    "Damaged components",
    "2024-01-01",
    "2026-06-01"
  ),
  // No status_change_date: only "All time" can place it.
  device(
    "d7",
    "p5",
    "Wheelchair",
    "Not applicable",
    "Recovered for recycling",
    "Outgrew device",
    "2023-01-01"
  ),
];

/** Loads Code.gs with the fixture (or the rows given) and a signed-in nurse. */
function setup(overrides) {
  const opts = overrides || {};
  const tabs = {
    Patients: [PATIENT_HEADERS].concat(opts.patients || PATIENTS),
    Followups: [FOLLOWUP_HEADERS].concat(opts.followups || FOLLOWUPS),
    Devices: [DEVICE_HEADERS].concat(opts.devices || DEVICES),
    "Audit Log": [AUDIT_HEADERS],
    Staff: [STAFF_HEADERS, [NURSE, "Nurse", "staff", "yes", "", ""]],
  };
  if (opts.noDevicesTab) delete tabs.Devices;
  return loadCode({
    now: NOW,
    tabs: tabs,
    config: { GOOGLE_CLIENT_ID: CLIENT_ID },
    tokenInfo: (token) =>
      token === "token-for:" + NURSE
        ? {
            code: 200,
            body: JSON.stringify({
              iss: "https://accounts.google.com",
              aud: CLIENT_ID,
              email: NURSE,
              email_verified: "true",
              exp: String(Math.floor(NOW.getTime() / 1000) + 3000),
            }),
          }
        : { code: 400, body: '{"error":"invalid_token"}' },
  });
}

/** getInsightsData's answer as plain Node objects. */
function insights(code, options) {
  return JSON.parse(JSON.stringify(code.getInsightsData(options, NURSE)));
}

/** Sends a POST body through doPost and returns the parsed JSON answer. */
function post(code, body) {
  const output = code.doPost({
    postData: { contents: JSON.stringify(Object.assign({ id_token: "token-for:" + NURSE }, body)) },
  });
  return JSON.parse(output.getContent());
}

/** The Audit Log rows written so far (the header row left out). */
function auditRows(code) {
  return code.tabs["Audit Log"].rows.slice(1);
}

// ---------------------------------------------------------------------------
// The three sections
// ---------------------------------------------------------------------------
test("insights 1. patient mix: active patients by level and cause, biggest first", () => {
  const data = insights(setup());
  assert.equal(data.ok, true, data.error);
  // Bongi (bilateral) counts once under each of her two levels. Fana is
  // inactive, so her Transfemoral is not counted.
  assert.deepEqual(data.patient_mix.amputation_level_counts, [
    { level: TT, count: 3 },
    { level: TF, count: 2 },
  ]);
  // Equal counts are sorted A to Z, so the order never jumps between loads.
  assert.deepEqual(data.patient_mix.amputation_cause_counts, [
    { cause: "diabetes", count: 2 },
    { cause: "trauma", count: 1 },
    { cause: "vascular", count: 1 },
  ]);
});

test("insights 2. device inventory: in the field by type, every status, and why they left", () => {
  const data = insights(setup(), { preset: "last_90_days" });
  // In the field: d1 and d4 (Active) and d2 (Replacement needed, not yet
  // replaced). d3 was replaced by d4, so it is not counted.
  assert.deepEqual(data.device_inventory.device_type_counts, [
    { type: "Prosthetic leg", count: 3 },
  ]);
  assert.deepEqual(data.device_inventory.device_status_counts, [
    { status: "Active", count: 2 },
    { status: "Replacement needed", count: 2 },
    { status: "Abandoned", count: 1 },
    { status: "Decommissioned", count: 1 },
    { status: "Recovered for recycling", count: 1 },
  ]);
  // 19 Sep to 17 Dec: d2 and d5 (socket) and d3 (damaged).
  assert.deepEqual(data.device_inventory.abandonment_reason_counts, [
    { reason: "Socket no longer fits", count: 2 },
    { reason: "Damaged components", count: 1 },
  ]);
});

test("insights 3. operational health: one point per week, worked out as at each week's end", () => {
  const data = insights(setup(), { preset: "last_30_days" });
  assert.deepEqual(data.date_range, {
    preset: "last_30_days",
    start_date: "2026-11-18",
    end_date: "2026-12-17",
    label: "Last 30 days",
  });
  const health = data.operational_health;
  // Weeks run Monday to Sunday; the first starts on the range's first day
  // (a Wednesday) and the last ends today (a Thursday).
  assert.deepEqual(
    health.contact_success_rate_timeline.map((w) => [
      w.week_start,
      w.rate_percent,
      w.attempts,
      w.successes,
    ]),
    [
      ["2026-11-18", null, 0, 0], // no calls in the 30 days to 22 Nov
      ["2026-11-23", null, 0, 0],
      ["2026-11-30", 67, 3, 2], // calls in the 30 days to 6 Dec
      ["2026-12-07", 75, 4, 3],
      ["2026-12-14", 75, 4, 3],
    ]
  );
  assert.deepEqual(
    health.overdue_timeline.map((w) => [w.week_start, w.overdue_count, w.critical_count]),
    [
      ["2026-11-18", 1, 1], // only f6 (52 days late)
      ["2026-11-23", 2, 1], // f1 is 9 days late by 29 Nov
      ["2026-11-30", 2, 1], // f2 was reached on 5 Dec, so it never shows
      ["2026-12-07", 2, 2], // f1 is 23 days late by 13 Dec: critical
      ["2026-12-14", 2, 2],
    ]
  );
  assert.deepEqual(
    health.followup_volume.map((w) => [w.week_start, w.scheduled, w.completed]),
    [
      ["2026-11-18", 1, 0], // f1
      ["2026-11-23", 1, 0], // f2
      ["2026-11-30", 0, 1], // f2 reached (Fana's ad hoc call is for an inactive patient)
      ["2026-12-07", 1, 1], // f3, due and reached
      ["2026-12-14", 0, 0],
    ]
  );
});

test("insights 4. the last week matches the dashboard tiles for the same day", () => {
  const code = setup();
  const data = insights(code, { preset: "last_30_days" });
  const dashboard = JSON.parse(JSON.stringify(code.getDashboardData()));
  const lastRate = data.operational_health.contact_success_rate_timeline.slice(-1)[0];
  const lastOverdue = data.operational_health.overdue_timeline.slice(-1)[0];
  assert.equal(lastRate.rate_percent, dashboard.contact_success_rate_30d);
  assert.equal(lastRate.attempts, dashboard.contact_attempts_30d);
  assert.equal(lastOverdue.overdue_count, dashboard.overdue_count);
  assert.equal(lastOverdue.critical_count, dashboard.critical_count);
});

// ---------------------------------------------------------------------------
// Date ranges
// ---------------------------------------------------------------------------
test("insights 5. date range: devices whose status changed outside the range are left out", () => {
  const code = setup();
  // 1 May to 30 Jun 2026: only d6 (1 Jun).
  const custom = insights(code, {
    preset: "custom",
    start_date: "2026-05-01",
    end_date: "2026-06-30",
  });
  assert.equal(custom.ok, true, custom.error);
  assert.equal(custom.date_range.label, "01/05/2026 to 30/06/2026");
  assert.deepEqual(custom.device_inventory.abandonment_reason_counts, [
    { reason: "Damaged components", count: 1 },
  ]);
  // All time adds d6, and d7, which has no date at all.
  const allTime = insights(code, { preset: "all_time" });
  assert.equal(allTime.date_range.start_date, "2023-01-01"); // d7's fitted date
  assert.deepEqual(allTime.device_inventory.abandonment_reason_counts, [
    { reason: "Damaged components", count: 2 },
    { reason: "Socket no longer fits", count: 2 },
    { reason: "Outgrew device", count: 1 },
  ]);
  // Today's inventory does not depend on the range.
  assert.deepEqual(
    custom.device_inventory.device_status_counts,
    allTime.device_inventory.device_status_counts
  );
});

test("insights 6. date range: weeks and follow-ups outside the range are left out", () => {
  // 7 to 13 Dec: one full week. f1 and f6 were due before it, so they are
  // not "scheduled" in it, though they are still overdue in it.
  const data = insights(setup(), { start_date: "2026-12-07", end_date: "2026-12-13" });
  assert.equal(data.date_range.preset, "custom"); // dates alone mean a custom range
  assert.deepEqual(data.operational_health.followup_volume, [
    { week_start: "2026-12-07", scheduled: 1, completed: 1 },
  ]);
  assert.deepEqual(data.operational_health.overdue_timeline, [
    { week_start: "2026-12-07", overdue_count: 2, critical_count: 2 },
  ]);
});

test("insights 7. not recorded details are counted apart, and kept out of the charts", () => {
  const data = insights(setup());
  // Dumi: side, level and cause all missing. Eve: second side's level missing.
  assert.deepEqual(data.patient_mix.not_recorded_counts, { level: 2, cause: 1, side: 1 });
  const labels = data.patient_mix.amputation_level_counts
    .map((b) => b.level)
    .concat(data.patient_mix.amputation_cause_counts.map((b) => b.cause));
  assert.ok(!labels.includes("Not recorded"));
  assert.ok(!labels.includes(""));
});

// ---------------------------------------------------------------------------
// Empty clinics
// ---------------------------------------------------------------------------
test("insights 8. an empty clinic gives empty lists and zero weeks, not errors", () => {
  const data = insights(setup({ patients: [], followups: [], devices: [] }));
  assert.equal(data.ok, true, data.error);
  assert.deepEqual(data.patient_mix.amputation_level_counts, []);
  assert.deepEqual(data.patient_mix.amputation_cause_counts, []);
  assert.deepEqual(data.patient_mix.not_recorded_counts, { level: 0, cause: 0, side: 0 });
  assert.deepEqual(data.device_inventory.device_type_counts, []);
  assert.deepEqual(data.device_inventory.device_status_counts, []);
  assert.deepEqual(data.device_inventory.abandonment_reason_counts, []);
  // The default range is the last 90 days: 19 Sep to 17 Dec is 14 weeks.
  const rates = data.operational_health.contact_success_rate_timeline;
  assert.equal(rates.length, 14);
  assert.ok(rates.every((w) => w.rate_percent === null && w.attempts === 0));
  assert.ok(data.operational_health.overdue_timeline.every((w) => w.overdue_count === 0));
  // All time on an empty Sheet is just today.
  const allTime = insights(setup({ patients: [], followups: [], devices: [] }), {
    preset: "all_time",
  });
  assert.equal(allTime.operational_health.followup_volume.length, 1);
});

test("insights 9. a Sheet with no Devices tab yet still answers, with empty device charts", () => {
  const data = insights(setup({ noDevicesTab: true }));
  assert.equal(data.ok, true, data.error);
  assert.equal(data.devices_tab_missing, true);
  assert.deepEqual(data.device_inventory.device_status_counts, []);
  assert.equal(data.patient_mix.amputation_level_counts.length, 2);
});

// ---------------------------------------------------------------------------
// The Audit Log and the allow list
// ---------------------------------------------------------------------------
test("insights 10. view_insights is logged with who, the range and the counts, and no names", () => {
  const code = setup();
  const answer = post(code, { action: "getInsights", options: { preset: "last_30_days" } });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.signed_in_as, NURSE);

  const rows = auditRows(code);
  assert.equal(rows.length, 1);
  const [timestamp, email, action, patientId, tabs, details] = rows[0];
  assert.equal(new Date(timestamp).getTime(), NOW.getTime());
  assert.equal(email, "'" + NURSE);
  assert.equal(action, "'view_insights");
  assert.equal(patientId, "");
  assert.equal(tabs, "'Patients, Followups, Devices");
  assert.equal(
    details,
    "'getInsights (Demo Clinic): Last 30 days (18/11/2026 to 17/12/2026); counted 6 patient " +
      "rows, 6 follow-up rows and 7 device rows; counts only, no names"
  );
  // Neither the log nor the answer holds a name or a phone number.
  assert.doesNotMatch(rows[0].join(" "), /Alice|Bongi|082/);
  assert.doesNotMatch(JSON.stringify(answer), /Alice|Bongi|Dumi|082000/);
});

test("insights 11. if the Audit Log can't be written, no numbers are sent", () => {
  const code = setup();
  delete code.tabs["Audit Log"];
  const answer = post(code, { action: "getInsights" });
  assert.equal(answer.ok, false);
  assert.match(answer.error, /Audit Log/);
  assert.equal(answer.patient_mix, undefined);
});

test("insights 12. unknown option keys, presets and dates are refused, and nothing is logged", () => {
  const code = setup();
  const refused = [
    [
      { patient_id: "p1" },
      /Unknown key in options: patient_id\. Use only: preset, start_date, end_date/,
    ],
    [{ preset: "last_week" }, /Unknown preset/],
    [{ preset: "last_90_days", start_date: "2026-01-01" }, /only go with preset "custom"/],
    [{ preset: "custom", start_date: "2026-12-10" }, /needs start_date and end_date/],
    [{ start_date: "2026-12-10", end_date: "2026-12-01" }, /on or before end_date/],
    [{ start_date: "2026-12-10", end_date: "2026-12-18" }, /can't be after today/],
    [{ start_date: "2026-02-30", end_date: "2026-03-01" }, /YYYY-MM-DD/],
    [["last_90_days"], /must be an object/],
  ];
  refused.forEach(([options, message]) => {
    const answer = post(code, { action: "getInsights", options });
    assert.equal(answer.ok, false, JSON.stringify(options));
    assert.equal(answer.code, "bad_request");
    assert.match(answer.error, message);
  });
  assert.equal(auditRows(code).length, 0);
});

// ---------------------------------------------------------------------------
// Drill-down: the people behind one number
// ---------------------------------------------------------------------------
test("insights 13. drill-down lists the same rows the bar counts, and logs the look first", () => {
  const code = setup();
  const options = { preset: "last_90_days" };
  const answer = post(code, {
    action: "getInsightsDrilldown",
    options,
    segment: { chart: "abandonment_reason", key: "Socket no longer fits" },
  });
  assert.equal(answer.ok, true, answer.error);
  assert.equal(answer.kind, "devices");
  assert.deepEqual(
    answer.rows.map((r) => [r.full_name, r.device_id, r.device_status, r.status_change_date]),
    [
      ["Bongi Dube", "d2", "Replacement needed", "2026-11-20"],
      ["Fana Mthembu", "d5", "Abandoned", "2026-12-10"],
    ]
  );
  // The bar said 2 as well.
  const bar = insights(code, options).device_inventory.abandonment_reason_counts[0];
  assert.equal(bar.count, answer.rows.length);

  const [, email, action, patientId, , details] = auditRows(code)[0];
  assert.equal(email, "'" + NURSE);
  assert.equal(action, "'view_insights_drilldown");
  assert.equal(patientId, "");
  assert.equal(
    details,
    "'getInsightsDrilldown (Demo Clinic): Why devices left service: Socket no longer fits, " +
      "Last 90 days (19/09/2026 to 17/12/2026); listed 2 rows"
  );

  // A weekly chart: the critical follow-ups in the week of 7 Dec.
  const critical = post(code, {
    action: "getInsightsDrilldown",
    options: { preset: "last_30_days" },
    segment: { chart: "overdue", key: "2026-12-07", series: "critical" },
  });
  assert.deepEqual(
    critical.rows.map((r) => [r.full_name, r.followup_type, r.scheduled_date]),
    [
      ["Alice Adams", "week_2", "2026-11-20"],
      ["Dumi Zulu", "month_6", "2026-10-01"],
    ]
  );
});

test("insights 14. drill-down refuses a chart or series it does not know, and logs nothing", () => {
  const code = setup();
  const refused = [
    [{ chart: "phone_numbers", key: "x" }, /Unknown chart/],
    [{ chart: "overdue", key: "2026-12-07" }, /needs segment.series: overdue or critical/],
    [{ chart: "device_type", key: "Walker", series: "overdue" }, /has no series/],
    [{ chart: "not_recorded", key: "phone" }, /level, cause, side/],
    [{ chart: "device_type", key: "Walker", extra: 1 }, /Unknown key in segment: extra/],
    [undefined, /segment is required/],
  ];
  refused.forEach(([segment, message]) => {
    const answer = post(code, { action: "getInsightsDrilldown", segment });
    assert.equal(answer.ok, false);
    assert.equal(answer.code, "bad_request");
    assert.match(answer.error, message);
  });
  assert.equal(auditRows(code).length, 0);
});
