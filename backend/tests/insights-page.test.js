/**
 * Offline tests for the Insights page's own logic in insights.js (the file
 * the browser runs), as opposed to the server's numbers, which
 * backend/tests/insights.test.js checks.
 *
 * Like page.test.js, the scripts are loaded into a sandbox with the small
 * pretend page from fake-dom.js. Chart.js is replaced by a stand-in that
 * only remembers what each chart was asked to draw, and the network call is
 * replaced too, so nothing is drawn and nothing is sent.
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { makeDocument, click } = require("./fake-dom");

const ROOT = path.join(__dirname, "..", "..");

/**
 * A stand-in for Chart.js: new Chart(canvas, config) is remembered in
 * charts, and the defaults object has the parts insights.js sets.
 */
function makeFakeChart() {
  const charts = [];
  function FakeChart(canvas, config) {
    this.canvas = canvas;
    this.config = config;
    this.destroyed = false;
    charts.push(this);
  }
  FakeChart.prototype.destroy = function () {
    this.destroyed = true;
  };
  FakeChart.defaults = { font: {}, plugins: { tooltip: {}, legend: { labels: {} } } };
  return { FakeChart, charts };
}

/** Loads shared.js and insights.js, in the order insights.html does. */
function loadPage() {
  const document = makeDocument();
  const { FakeChart, charts } = makeFakeChart();
  const sandbox = vm.createContext({
    window: {},
    document,
    Option: document.Option,
    Chart: FakeChart,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  ["shared.js", "insights.js"].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), sandbox, { filename: file });
  });
  return { page: sandbox, document, charts };
}

/** Lets the page finish what it does after an answer (the code after "await"). */
function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

/** The chart drawn for one server chart id. */
function chartFor(charts, document, id) {
  return charts.find((c) => c.canvas.parentNode.parentNode.dataset.chart === id);
}

/** A getInsights answer, shaped like the server's (see insights.test.js). */
function serverAnswer() {
  return {
    ok: true,
    signed_in_as: "nurse@clinic.org",
    generated_at: "2026-12-17T08:00:00.000Z",
    date_range: {
      preset: "last_30_days",
      start_date: "2026-11-18",
      end_date: "2026-12-17",
      label: "Last 30 days",
    },
    patient_mix: {
      amputation_level_counts: [
        { level: "Transtibial (below knee)", count: 3 },
        { level: "Through knee / Knee disarticulation", count: 2 },
      ],
      amputation_cause_counts: [
        { cause: "diabetes", count: 2 },
        { cause: "trauma", count: 1 },
      ],
      not_recorded_counts: { level: 2, cause: 1, side: 0 },
    },
    device_inventory: {
      device_type_counts: [{ type: "Prosthetic leg", count: 3 }],
      device_status_counts: [
        { status: "Active", count: 2 },
        { status: "Abandoned", count: 1 },
      ],
      abandonment_reason_counts: [
        { reason: "Socket no longer fits", count: 2 },
        { reason: "Outgrew device", count: 1 },
      ],
    },
    operational_health: {
      contact_success_rate_timeline: [
        { week_start: "2026-12-07", rate_percent: null, attempts: 0, successes: 0 },
        { week_start: "2026-12-14", rate_percent: 75, attempts: 4, successes: 3 },
      ],
      overdue_timeline: [
        { week_start: "2026-12-07", overdue_count: 2, critical_count: 1 },
        { week_start: "2026-12-14", overdue_count: 2, critical_count: 2 },
      ],
      followup_volume: [
        { week_start: "2026-12-07", scheduled: 1, completed: 1 },
        { week_start: "2026-12-14", scheduled: 0, completed: 0 },
      ],
    },
    rows_aggregated: { patients: 6, followups: 6, devices: 7 },
    devices_tab_missing: false,
  };
}

/** The same answer for a clinic with nothing in it yet. */
function emptyAnswer() {
  const answer = serverAnswer();
  answer.patient_mix = {
    amputation_level_counts: [],
    amputation_cause_counts: [],
    not_recorded_counts: { level: 0, cause: 0, side: 0 },
  };
  answer.device_inventory = {
    device_type_counts: [],
    device_status_counts: [],
    abandonment_reason_counts: [],
  };
  answer.operational_health = {
    contact_success_rate_timeline: [
      { week_start: "2026-12-14", rate_percent: null, attempts: 0, successes: 0 },
    ],
    overdue_timeline: [{ week_start: "2026-12-14", overdue_count: 0, critical_count: 0 }],
    followup_volume: [{ week_start: "2026-12-14", scheduled: 0, completed: 0 }],
  };
  return answer;
}

const plain = (value) => JSON.parse(JSON.stringify(value));

test("insights page 1. every chart is drawn from the server's numbers, in brand colours", () => {
  const { page, document, charts } = loadPage();
  page.renderInsights(serverAnswer());

  assert.deepEqual(
    charts.map((c) => c.canvas.parentNode.parentNode.dataset.chart),
    [
      "amputation_level",
      "amputation_cause",
      "device_type",
      "device_status",
      "abandonment_reason",
      "contact_success",
      "overdue",
      "followup_volume",
    ]
  );
  // Each card went into its own section.
  assert.equal(document.getElementById("mix-charts").children.length, 2);
  assert.equal(document.getElementById("device-charts").children.length, 3);
  assert.equal(document.getElementById("health-charts").children.length, 3);

  // Horizontal bars, longest first, long labels split over two lines.
  const level = chartFor(charts, document, "amputation_level").config;
  assert.equal(level.options.indexAxis, "y");
  assert.deepEqual(plain(level.data.labels), [
    ["Transtibial", "(below knee)"],
    ["Through knee", "Knee disarticulation"],
  ]);
  assert.deepEqual(plain(level.data.datasets[0].data), [3, 2]);
  assert.deepEqual(plain(level.data.datasets[0].backgroundColor), ["#304968", "#304968"]); // Deep Atlantic
  // Causes are shown with a capital letter.
  assert.deepEqual(plain(chartFor(charts, document, "amputation_cause").config.data.labels), [
    "Diabetes",
    "Trauma",
  ]);

  // Device status: each bar in its badge colour.
  const status = chartFor(charts, document, "device_status").config;
  assert.deepEqual(plain(status.data.datasets[0].backgroundColor), ["#a9b9a4", "#b84a3a"]);
  // Why devices left service: the two key reasons in Warm Coral, the rest grey.
  const reasons = chartFor(charts, document, "abandonment_reason").config;
  assert.deepEqual(plain(reasons.data.datasets[0].backgroundColor), ["#e47e65", "#6b6f74"]);
  const reasonCard = document.querySelector(".chart-caption");
  assert.match(reasonCard.textContent, /Goxo, Visagie and Ned \(2026\).*74%.*Eastern Cape/);

  // The success rate line with its dashed 80% target, up to 100%.
  const success = chartFor(charts, document, "contact_success").config;
  assert.equal(success.type, "line");
  assert.deepEqual(plain(success.data.datasets[0].data), [null, 75]);
  assert.deepEqual(plain(success.data.datasets[1].data), [80, 80]);
  assert.deepEqual(plain(success.data.datasets[1].borderDash), [6, 5]);
  assert.equal(success.options.scales.y.max, 100);

  // Overdue in Sunshine, critical in Critical Red; volume as grouped bars.
  const overdue = chartFor(charts, document, "overdue").config;
  assert.deepEqual(plain(overdue.data.datasets.map((d) => [d.label, d.borderColor])), [
    ["Overdue", "#e6c45f"],
    ["Critical", "#b84a3a"],
  ]);
  const volume = chartFor(charts, document, "followup_volume").config;
  assert.equal(volume.type, "bar");
  assert.deepEqual(plain(volume.data.datasets.map((d) => [d.label, d.backgroundColor])), [
    ["Scheduled", "#304968"],
    ["Completed", "#a9b9a4"],
  ]);

  // Every chart says what it shows to a screen reader.
  charts.forEach((c) => assert.ok(c.canvas.getAttribute("aria-label").length > 20));
  assert.equal(
    chartFor(charts, document, "amputation_level").canvas.getAttribute("aria-label"),
    "Amputation level, a bar chart. Transtibial (below knee): 3, " +
      "Through knee / Knee disarticulation: 2."
  );
  assert.equal(
    document.getElementById("range-label").textContent,
    "Last 30 days: 18 Nov 2026 to 17 Dec 2026"
  );

  // Loading again replaces the charts instead of drawing over them.
  page.renderInsights(serverAnswer());
  assert.equal(charts.filter((c) => c.destroyed).length, 8);
});

test("insights page 2. an empty clinic gets short messages, not empty charts", () => {
  const { page, document, charts } = loadPage();
  page.renderInsights(emptyAnswer());
  assert.equal(charts.length, 0);
  const messages = document.querySelectorAll(".chart-empty").map((p) => p.textContent);
  assert.deepEqual(messages, [
    "No active patient has an amputation level recorded yet.",
    "No active patient has an amputation cause recorded yet.",
    "No devices recorded yet. Add them on each patient's page.",
    "No devices recorded yet. Add them on each patient's page.",
    "No device left service in this date range.",
    "No calls were logged in this date range.",
    "Nothing to show in this date range.",
    "Nothing to show in this date range.",
  ]);
  assert.equal(
    document.getElementById("data-quality").textContent,
    "Data qualityNo active patients yet."
  );
});

test("insights page 3. pressing a bar asks for the people behind it and lists them", async () => {
  const { page, document, charts } = loadPage();
  vm.runInContext('loadedOptions = { preset: "last_30_days" };', page);
  page.renderInsights(serverAnswer());
  const sent = [];
  page.postToServer = (body) => {
    sent.push(plain(body));
    return Promise.resolve({
      ok: true,
      kind: "devices",
      title: "Why devices left service: Socket no longer fits",
      rows: [
        {
          patient_id: "p2",
          full_name: "Bongi Dube",
          primary_phone: "0820000002",
          assigned_practitioner: "Dr B",
          device_type: "Prosthetic leg",
          side: "Right",
          device_status: "Replacement needed",
          status_reason: "Socket no longer fits",
          status_change_date: "2026-11-20",
        },
        {
          patient_id: "p6",
          full_name: "Fana Mthembu",
          primary_phone: "0820000006",
          assigned_practitioner: "",
          device_type: "Prosthetic leg",
          side: "Left",
          device_status: "Abandoned",
          status_reason: "Socket no longer fits",
          status_change_date: "2026-12-10",
        },
      ],
    });
  };

  // A click on the first bar of "Why devices left service".
  const reasons = chartFor(charts, document, "abandonment_reason").config;
  reasons.options.onClick({}, [{ index: 0, datasetIndex: 0 }]);
  await settle();
  assert.deepEqual(sent, [
    {
      action: "getInsightsDrilldown",
      options: { preset: "last_30_days" },
      segment: { chart: "abandonment_reason", key: "Socket no longer fits" },
    },
  ]);
  const dialog = document.getElementById("drilldown");
  assert.equal(dialog.open, true);
  assert.equal(
    document.getElementById("drilldown-title").textContent,
    "2 devices: Socket no longer fits"
  );
  assert.equal(
    document.getElementById("drilldown-intro").textContent,
    "2 devices, A to Z. Press a name to open their record."
  );
  const items = document.getElementById("drilldown-list").children;
  assert.deepEqual(
    items.map((li) => li.querySelector("a").href),
    ["patient.html?id=p2", "patient.html?id=p6"]
  );
  assert.match(
    items[1].textContent,
    /Fana Mthembu.*Prosthetic leg, Left.*Not assigned · Abandoned: Socket no longer fits on 10 Dec 2026/
  );

  // A point on a weekly chart sends the week and which line it is on.
  chartFor(charts, document, "overdue").config.options.onClick({}, [{ index: 1, datasetIndex: 1 }]);
  assert.deepEqual(sent[1].segment, { chart: "overdue", key: "2026-12-14", series: "critical" });
  // The dashed target line, and a week with no calls, open nothing.
  const success = chartFor(charts, document, "contact_success").config;
  success.options.onClick({}, [{ index: 1, datasetIndex: 1 }]);
  success.options.onClick({}, [{ index: 0, datasetIndex: 0 }]);
  assert.equal(sent.length, 2);

  // Close puts the list away.
  click(document.getElementById("drilldown-close-button"));
  assert.equal(dialog.open, false);
});

test("insights page 4. the numbers table and the data quality line open the same lists", () => {
  const { page, document } = loadPage();
  vm.runInContext('loadedOptions = { preset: "last_30_days" };', page);
  page.renderInsights(serverAnswer());
  const sent = [];
  page.postToServer = (body) => {
    sent.push(plain(body));
    return new Promise(() => {}); // still loading
  };

  // Each number above 0 is a button whose label says what it shows.
  const labels = document
    .querySelectorAll(".count-button")
    .map((button) => button.getAttribute("aria-label"));
  assert.ok(labels.includes("Show 3 patients: Transtibial (below knee)"));
  assert.ok(labels.includes("Show 2 follow-ups, critical, week of 14 Dec 2026"));
  assert.ok(labels.includes("Show 4 calls in the 30 days to the end of the week of 14 Dec 2026"));
  // A 0 is plain text: nothing to list.
  assert.ok(document.querySelectorAll(".count-zero").length > 0);

  click(document.querySelectorAll(".count-button")[0]);
  assert.deepEqual(sent[0].segment, { chart: "amputation_level", key: "Transtibial (below knee)" });

  // Data quality: one sentence per gap, the side left out because it is 0.
  const quality = document.getElementById("data-quality");
  assert.equal(
    quality.textContent,
    "Data quality2 patients have no amputation level recorded. " +
      "1 has no amputation cause recorded. Edit a patient record to fix."
  );
  click(quality.querySelectorAll(".link-button")[1]);
  assert.deepEqual(sent[1].segment, { chart: "not_recorded", key: "cause" });
});

test("insights page 5. a custom range is checked before anything is sent", () => {
  const { page, document } = loadPage();
  const select = document.getElementById("range-select");
  select.value = "last_12_months";
  assert.deepEqual(plain(page.readRangeOptions()), { options: { preset: "last_12_months" } });

  select.value = "custom";
  const start = document.querySelectorAll(".date-text")[0];
  const end = document.querySelectorAll(".date-text")[1];
  assert.match(page.readRangeOptions().error, /both a From date and a To date/);
  start.value = "31/02/2026";
  end.value = "01/03/2026";
  assert.match(page.readRangeOptions().error, /dd\/mm\/yyyy/);
  start.value = "10/12/2026";
  end.value = "01/12/2026";
  assert.match(page.readRangeOptions().error, /on or before the To date/);
  start.value = "01/12/2099";
  end.value = "31/12/2099";
  assert.match(page.readRangeOptions().error, /after today/);
  start.value = "01/10/2026";
  end.value = "30/11/2026";
  assert.deepEqual(plain(page.readRangeOptions()), {
    options: { preset: "custom", start_date: "2026-10-01", end_date: "2026-11-30" },
  });
});

test("insights page 6. the chart colours match the brand palette in style.css", () => {
  const { page } = loadPage();
  const css = fs.readFileSync(path.join(ROOT, "style.css"), "utf8");
  const cssValue = (name) => new RegExp("--" + name + ":\\s*(#[0-9a-f]{6})", "i").exec(css)[1];
  const brand = plain(vm.runInContext("BRAND", page));
  assert.equal(brand.deepAtlantic, cssValue("brand-primary"));
  assert.equal(brand.warmCoral, cssValue("brand-coral"));
  assert.equal(brand.sunshine, cssValue("brand-yellow"));
  assert.equal(brand.eucalyptus, cssValue("brand-sage"));
  assert.equal(brand.criticalRed, cssValue("brand-critical"));
  assert.equal(brand.graphite, cssValue("text-primary"));
  assert.equal(brand.mutedGrey, cssValue("text-muted"));
  assert.equal(brand.borderSoft, cssValue("border-soft"));
});
