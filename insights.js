/**
 * Amputee Rehab Tracker: the Insights page (insights.html)
 *
 * Charts for the clinic coordinator. Internal use, not for funders. Every
 * chart answers one question a coordinator asks:
 *
 *   Patient mix          Who are our active patients? (levels and causes)
 *   Device inventory     What devices are in the field, and why do they leave service?
 *   Operational health   Are we reaching people early enough, and is the
 *                        overdue backlog shrinking?
 *
 * The server (getInsights in backend/Code.gs) works out every number and
 * sends counts only, never names. Pressing a bar or a point (or a number in
 * a chart's "Show the numbers" table) asks the server for the patients
 * behind it (getInsightsDrilldown) and shows them in a dialog. Both requests
 * are written to the Audit Log by the server.
 *
 * Load order (see insights.html): shared.js (sign-in, postToServer, toasts,
 * date boxes), then vendor/chartjs/chart.umd.min.js (Chart.js, which creates
 * the global "Chart"), then this file.
 *
 * What is in this file:
 *   Settings              brand colours for the charts, the 80% target, the paper's caption
 *   loadInsights()        asks the server for the chosen date range and draws the page
 *   chartSpecs()          turns the server's answer into one plain description per chart
 *   chartConfig()         turns one description into the settings Chart.js needs
 *   chart cards           makeChartCard() builds a card: heading, chart, numbers table, copy button
 *   data quality line     renderDataQuality() lists the missing sides, levels and causes
 *   date range            the dropdown and the custom From and To boxes
 *   drill-down            openDrilldown() shows the patients behind one number
 *   copy as PNG           copyChartImage() puts a chart on the clipboard for a team meeting
 *
 * Safety notes: every value from the server goes on the page with
 * textContent, never innerHTML. Chart.js draws its labels on a canvas, as
 * pictures of text, so nothing in them can run as code either.
 */
"use strict";

// ---------------------------------------------------------------------------
// 1. Settings
// ---------------------------------------------------------------------------
// The brand palette from the top of style.css. Chart.js draws on a canvas
// and can't read CSS variables, so the values are written here as well. A
// test in backend/tests/insights-page.test.js checks they still match.
const BRAND = {
  deepAtlantic: "#304968",
  warmCoral: "#e47e65",
  sunshine: "#e6c45f",
  eucalyptus: "#a9b9a4",
  criticalRed: "#b84a3a",
  graphite: "#343b40",
  mutedGrey: "#6b6f74",
  borderSoft: "#e5dfcf",
  cardWhite: "#ffffff",
};

// The order colours are handed out in when a chart has no colour rule of
// its own.
const CHART_COLOUR_SEQUENCE = [
  BRAND.deepAtlantic,
  BRAND.warmCoral,
  BRAND.sunshine,
  BRAND.eucalyptus,
  BRAND.criticalRed,
  BRAND.graphite,
];

// Each device status in the colour of its badge on the patient page.
const DEVICE_STATUS_COLOURS = {
  Active: BRAND.eucalyptus,
  "Replacement needed": BRAND.sunshine,
  Abandoned: BRAND.criticalRed,
  "Recovered for recycling": BRAND.deepAtlantic,
  Decommissioned: BRAND.mutedGrey,
};

// The two reasons the Eastern Cape study found behind 74% of abandonment.
// The "Why devices left service" chart draws them in Warm Coral and every
// other reason in grey, so the eye goes to them first.
const KEY_REASONS = ["Socket no longer fits", "Damaged components"];
const KEY_REASONS_CAPTION =
  "Goxo, Visagie and Ned (2026) found these two reasons behind 74% of abandonment among the " +
  "people they surveyed at three Eastern Cape prosthetic centres. See the README for the full " +
  "citation.";

// The contact success rate the clinic aims for, drawn as a dashed line.
const SUCCESS_TARGET_PERCENT = 80;

// How tall each chart is. A horizontal bar chart grows with its number of
// bars, so long lists stay readable; the weekly charts are a fixed height.
const BAR_ROW_HEIGHT_PX = 34;
const BAR_CHART_PADDING_PX = 56;
const MIN_BAR_CHART_HEIGHT_PX = 150;
const WEEKLY_CHART_HEIGHT_PX = 260;

// Labels longer than this many characters are split over two lines, so the
// bar charts fit a 375px phone screen.
const LABEL_WRAP_AT = 22;

// What a coordinator calls each kind of drill-down row, for the dialog.
const DRILLDOWN_NOUNS = {
  patients: ["patient", "patients"],
  devices: ["device", "devices"],
  calls: ["call", "calls"],
  followups: ["follow-up", "follow-ups"],
};

// The Chart.js chart objects on the page, by chart id, so they can be
// removed before redrawing and copied as a picture.
const charts = new Map();

// The date range of the charts on screen, sent again with a drill-down so
// its list matches the chart that was pressed. null before the first load.
let loadedOptions = null;

// Counts drill-down requests, so an answer that arrives after a newer
// request (or after the dialog closed) is ignored.
let drilldownRequestNumber = 0;

// The element that had focus when the dialog opened, to go back to.
let drilldownReturnFocus = null;

// The dd/mm/yyyy boxes for a custom range (see makeDateField in shared.js).
let rangeStartField = null;
let rangeEndField = null;

// ---------------------------------------------------------------------------
// 2. Start up
// ---------------------------------------------------------------------------
configureChartDefaults();
setUpRangeControls();
setUpDrilldownDialog();
startPage({ viewId: "insights", load: loadInsights, clear: clearInsights });

/**
 * Sets the look every chart shares: the brand font and colours, muted grid
 * lines, Graphite tooltips with white text, and no animation for people who
 * ask their device for less motion.
 */
function configureChartDefaults() {
  if (typeof Chart === "undefined") return; // loadInsights explains the problem
  Chart.defaults.font.family = '"Public Sans", sans-serif';
  Chart.defaults.font.size = 13;
  Chart.defaults.color = BRAND.graphite;
  Chart.defaults.borderColor = BRAND.borderSoft;
  Chart.defaults.backgroundColor = colourInSequence(0);
  Chart.defaults.plugins.tooltip.backgroundColor = BRAND.graphite;
  Chart.defaults.plugins.tooltip.titleColor = BRAND.cardWhite;
  Chart.defaults.plugins.tooltip.bodyColor = BRAND.cardWhite;
  Chart.defaults.plugins.tooltip.padding = 10;
  Chart.defaults.plugins.tooltip.cornerRadius = 6;
  Chart.defaults.plugins.legend.labels.usePointStyle = true;
  Chart.defaults.plugins.legend.labels.boxWidth = 10;
  Chart.defaults.plugins.legend.labels.boxHeight = 10;
  if (prefersReducedMotion()) Chart.defaults.animation = false;
}

/** True when the person's device asks for less motion. */
function prefersReducedMotion() {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

// ---------------------------------------------------------------------------
// 3. Load and show the data
// ---------------------------------------------------------------------------
/** Asks the server for the numbers in the chosen date range, then draws the page. */
async function loadInsights() {
  if (typeof Chart === "undefined") {
    showError(
      "The chart library could not load. Press Ctrl+Shift+R to reload the page, then try again.",
      true
    );
    return;
  }
  const range = readRangeOptions();
  if (range.error) {
    // Only a custom range can be wrong. Keep the page as it is and say why.
    showRangeError(range.error);
    return;
  }
  showRangeError("");
  showLoading("Loading the charts...");
  try {
    const data = await postToServer({ action: "getInsights", options: range.options });
    loadedOptions = range.options;
    showAccount(data.signed_in_as);
    // The page must be showing before the charts are drawn: Chart.js
    // measures the space it is given, which is zero while hidden.
    showState("ready");
    renderInsights(data);
  } catch (err) {
    showLoadError(err);
  }
}

/** Removes the charts and any drill-down list (startPage calls this on sign out). */
function clearInsights() {
  closeDrilldown();
  charts.forEach((chart) => chart.destroy());
  charts.clear();
  loadedOptions = null;
  ["mix-charts", "device-charts", "health-charts", "data-quality", "drilldown-list"].forEach((id) =>
    document.getElementById(id).replaceChildren()
  );
  setText("range-label", "");
  document.getElementById("last-updated").textContent = "Not loaded yet";
}

/** Draws every section from the server's answer. */
function renderInsights(data) {
  charts.forEach((chart) => chart.destroy());
  charts.clear();
  const sections = { "mix-charts": [], "device-charts": [], "health-charts": [] };
  chartSpecs(data).forEach((spec) => sections[spec.section].push(spec));
  Object.keys(sections).forEach((sectionId) => {
    const container = document.getElementById(sectionId);
    container.replaceChildren();
    sections[sectionId].forEach((spec) => {
      const card = makeChartCard(spec);
      container.appendChild(card.element);
      if (card.canvas) charts.set(spec.id, new Chart(card.canvas, chartConfig(spec)));
    });
  });
  renderDataQuality(data.patient_mix);
  setText("range-label", describeRange(data.date_range));
  if (data.generated_at) {
    setText("last-updated", "Last updated " + formatTimestamp(new Date(data.generated_at)));
  }
}

/** "Last 90 days: 22 Sep 2026 to 20 Dec 2026", for the line under the range picker. */
function describeRange(range) {
  const span = formatDate(range.start_date) + " to " + formatDate(range.end_date);
  return range.preset === "custom" ? "Custom range: " + span : range.label + ": " + span;
}

// ---------------------------------------------------------------------------
// 4. What each chart shows
// ---------------------------------------------------------------------------
/**
 * Turns the server's answer into one plain description ("spec") per chart.
 * Nothing here touches the page or Chart.js, so the tests can check it.
 *
 * A spec has:
 *   id, section      the server's chart name, and the page section it goes in
 *   title, subtitle  the card's heading and the line under it
 *   type             "hbar" (horizontal bars), "line" or "groupedBar"
 *   labels           what each bar or week is called on screen
 *   datasets         [{ series, label, data, colours, clickable, dashed }]
 *   emptyText        shown instead of the chart when every number is 0
 *   caption          an optional line under the chart
 *   ariaLabel        what a screen reader hears for the chart as a whole
 *   segment(i, d)    what to send for a drill-down on bar i of dataset d
 *   describeItem(i, d)  "3 patients: Transtibial (below knee)", for buttons
 *   noun             the drill-down rows' kind: patients, devices, calls, followups
 */
function chartSpecs(data) {
  const mix = data.patient_mix;
  const devices = data.device_inventory;
  const health = data.operational_health;
  const noDevicesText = data.devices_tab_missing
    ? "The Devices tab has not been set up yet."
    : "No devices recorded yet. Add them on each patient's page.";
  return [
    barSpec({
      id: "amputation_level",
      section: "mix-charts",
      title: "Amputation level",
      subtitle: "Active patients. A bilateral patient counts once for each level they have.",
      bars: mix.amputation_level_counts,
      keyField: "level",
      colour: () => BRAND.deepAtlantic,
      noun: "patients",
      emptyText: "No active patient has an amputation level recorded yet.",
    }),
    barSpec({
      id: "amputation_cause",
      section: "mix-charts",
      title: "Amputation cause",
      subtitle: "Active patients.",
      bars: mix.amputation_cause_counts,
      keyField: "cause",
      label: capitalise,
      colour: () => BRAND.warmCoral,
      noun: "patients",
      emptyText: "No active patient has an amputation cause recorded yet.",
    }),
    barSpec({
      id: "device_type",
      section: "device-charts",
      title: "Devices in the field by type",
      subtitle: "Active, or waiting for a replacement that has not been fitted yet.",
      bars: devices.device_type_counts,
      keyField: "type",
      colour: () => BRAND.deepAtlantic,
      noun: "devices",
      emptyText: noDevicesText,
    }),
    barSpec({
      id: "device_status",
      section: "device-charts",
      title: "All devices by status",
      subtitle: "Every device ever recorded, as it stands today.",
      bars: devices.device_status_counts,
      keyField: "status",
      colour: (key) => DEVICE_STATUS_COLOURS[key] || BRAND.borderSoft,
      noun: "devices",
      emptyText: noDevicesText,
    }),
    barSpec({
      id: "abandonment_reason",
      section: "device-charts",
      title: "Why devices left service",
      subtitle: "Abandoned, recovered, decommissioned or needing replacement, in this date range.",
      bars: devices.abandonment_reason_counts,
      keyField: "reason",
      colour: (key) => (KEY_REASONS.includes(key) ? BRAND.warmCoral : BRAND.mutedGrey),
      noun: "devices",
      emptyText: "No device left service in this date range.",
      caption: KEY_REASONS_CAPTION,
    }),
    successRateSpec(health.contact_success_rate_timeline),
    weeklySpec({
      id: "overdue",
      type: "line",
      title: "Overdue and critical follow-ups",
      subtitle:
        "At the end of each week. Overdue is more than " +
        OVERDUE_AFTER_DAYS +
        " days late, critical more than " +
        CRITICAL_AFTER_DAYS +
        ". Both should trend down.",
      weeks: health.overdue_timeline,
      series: [
        { series: "overdue", field: "overdue_count", label: "Overdue", colour: BRAND.sunshine },
        {
          series: "critical",
          field: "critical_count",
          label: "Critical",
          colour: BRAND.criticalRed,
        },
      ],
    }),
    weeklySpec({
      id: "followup_volume",
      type: "groupedBar",
      title: "Follow-up volume per week",
      subtitle: "Planned contacts due each week, and those where the patient was reached.",
      weeks: health.followup_volume,
      series: [
        {
          series: "scheduled",
          field: "scheduled",
          label: "Scheduled",
          colour: BRAND.deepAtlantic,
        },
        { series: "completed", field: "completed", label: "Completed", colour: BRAND.eucalyptus },
      ],
    }),
  ];
}

/** A horizontal bar chart: one bar per label, longest on top (the server sorts them). */
function barSpec(options) {
  const bars = options.bars || [];
  const keys = bars.map((bar) => bar[options.keyField]);
  const toLabel = options.label || ((key) => key);
  const names = keys.map(toLabel);
  const counts = bars.map((bar) => bar.count);
  const noun = options.noun;
  const describeItem = (index) => countWithNoun(counts[index], noun) + ": " + names[index];
  return {
    id: options.id,
    section: options.section,
    title: options.title,
    subtitle: options.subtitle,
    type: "hbar",
    labels: names,
    datasets: [
      {
        series: "",
        label: options.title,
        data: counts,
        colours: keys.map(options.colour),
        clickable: true,
      },
    ],
    emptyText: counts.some((n) => n > 0) ? "" : options.emptyText,
    caption: options.caption || "",
    noun: noun,
    ariaLabel:
      options.title +
      ", a bar chart. " +
      (names.length ? names.map((name, i) => name + ": " + counts[i]).join(", ") + "." : ""),
    segment: (index) => ({ chart: options.id, key: keys[index] }),
    describeItem: describeItem,
  };
}

/** The contact success rate line, with the 80% target as a dashed line. */
function successRateSpec(weeks) {
  const rows = weeks || [];
  const labels = rows.map((w) => formatShortDate(w.week_start));
  const rates = rows.map((w) => w.rate_percent);
  return {
    id: "contact_success",
    section: "health-charts",
    title: "Contact success rate",
    subtitle:
      "For each week, the share of calls in the 30 days before its last day that reached the " +
      "patient. Target " +
      SUCCESS_TARGET_PERCENT +
      "%.",
    type: "line",
    labels: labels,
    weekStarts: rows.map((w) => w.week_start),
    datasets: [
      {
        series: "",
        label: "Success rate",
        data: rates,
        colours: [BRAND.deepAtlantic],
        clickable: true,
        // The count behind each point is the number of calls, not the rate.
        counts: rows.map((w) => w.attempts),
        details: rows.map((w) => w.successes + " of " + plural(w.attempts, "call") + " reached"),
      },
      {
        series: "target",
        label: "Target " + SUCCESS_TARGET_PERCENT + "%",
        data: rows.map(() => SUCCESS_TARGET_PERCENT),
        colours: [BRAND.mutedGrey],
        clickable: false,
        dashed: true,
      },
    ],
    percent: true,
    emptyText: rows.some((w) => w.attempts > 0) ? "" : "No calls were logged in this date range.",
    caption: "",
    noun: "calls",
    ariaLabel:
      "Contact success rate, a line chart by week. " +
      rows
        .map(
          (w, i) =>
            "Week of " +
            labels[i] +
            ": " +
            (w.rate_percent === null ? "no calls" : w.rate_percent + "%")
        )
        .join(", ") +
      ".",
    segment: (index, datasetIndex) =>
      datasetIndex === 0 ? { chart: "contact_success", key: rows[index].week_start } : null,
    describeItem: (index) =>
      countWithNoun(rows[index].attempts, "calls") +
      " in the 30 days to the end of the week of " +
      formatDate(rows[index].week_start),
  };
}

/** A chart with one point (or bar) per week for each of its series. */
function weeklySpec(options) {
  const rows = options.weeks || [];
  const labels = rows.map((w) => formatShortDate(w.week_start));
  const datasets = options.series.map((s) => ({
    series: s.series,
    label: s.label,
    data: rows.map((w) => w[s.field]),
    colours: [s.colour],
    clickable: true,
  }));
  const allZero = datasets.every((d) => d.data.every((n) => !n));
  return {
    id: options.id,
    section: "health-charts",
    title: options.title,
    subtitle: options.subtitle,
    type: options.type,
    labels: labels,
    weekStarts: rows.map((w) => w.week_start),
    datasets: datasets,
    emptyText: allZero ? "Nothing to show in this date range." : "",
    caption: "",
    noun: "followups",
    ariaLabel:
      options.title +
      ", by week. " +
      rows
        .map(
          (w, i) =>
            "Week of " +
            labels[i] +
            ": " +
            datasets.map((d) => d.label + " " + d.data[i]).join(", ")
        )
        .join("; ") +
      ".",
    segment: (index, datasetIndex) => ({
      chart: options.id,
      key: rows[index].week_start,
      series: datasets[datasetIndex].series,
    }),
    describeItem: (index, datasetIndex) =>
      countWithNoun(datasets[datasetIndex].data[index], "followups") +
      ", " +
      datasets[datasetIndex].label.toLowerCase() +
      ", week of " +
      formatDate(rows[index].week_start),
  };
}

/**
 * The settings Chart.js needs for one chart: its type, data, colours, axes
 * and what a click does.
 */
function chartConfig(spec) {
  const horizontal = spec.type === "hbar";
  const datasets = spec.datasets.map((d, i) => {
    // A series without its own colour takes the next one in the brand sequence.
    const colours = d.colours && d.colours.length ? d.colours : [colourInSequence(i)];
    const colour = colours.length === 1 ? colours[0] : colours;
    const base = {
      label: d.label,
      data: d.data,
      backgroundColor: colour,
      borderColor: colour,
    };
    if (spec.type === "line") {
      return Object.assign(base, {
        borderWidth: d.dashed ? 1.5 : 2.5,
        borderDash: d.dashed ? [6, 5] : [],
        // Different point shapes, so the lines can be told apart without colour.
        pointStyle: d.dashed ? "line" : ["circle", "triangle", "rectRot"][i % 3],
        pointRadius: d.dashed ? 0 : 4,
        pointHoverRadius: d.dashed ? 0 : 7,
        spanGaps: true, // a week with no calls has no rate; join across it
        tension: 0.25,
      });
    }
    return Object.assign(base, {
      borderRadius: 4,
      maxBarThickness: horizontal ? 26 : 22,
    });
  });

  const countAxis = {
    beginAtZero: true,
    grid: { color: BRAND.borderSoft },
    ticks: { precision: 0 }, // whole numbers only
  };
  if (spec.percent) {
    countAxis.max = 100;
    countAxis.ticks = { callback: (value) => value + "%" };
  }
  const labelAxis = {
    grid: { display: false },
    ticks: horizontal ? {} : { maxRotation: 0, autoSkip: true, autoSkipPadding: 12 },
  };

  return {
    type: spec.type === "line" ? "line" : "bar",
    data: {
      labels: horizontal ? spec.labels.map(wrapLabel) : spec.labels,
      datasets: datasets,
    },
    options: {
      indexAxis: horizontal ? "y" : "x",
      responsive: true,
      maintainAspectRatio: false, // the card's chart frame sets the height
      interaction: horizontal
        ? { mode: "nearest", axis: "y", intersect: true }
        : { mode: "index", axis: "x", intersect: false },
      scales: horizontal ? { x: countAxis, y: labelAxis } : { x: labelAxis, y: countAxis },
      plugins: {
        // One series needs no key; two or more get one at the top.
        legend: { display: spec.datasets.length > 1, position: "top", align: "start" },
        tooltip: {
          filter: (item) => spec.datasets[item.datasetIndex].clickable,
          callbacks: {
            title: (items) => tooltipTitle(spec, items),
            label: (item) => tooltipLine(spec, item.datasetIndex, item.dataIndex),
          },
        },
      },
      onHover: (event, elements) => {
        const target = event.native && event.native.target;
        if (target) target.style.cursor = clickedSegment(spec, elements) ? "pointer" : "default";
      },
      onClick: (event, elements) => {
        const found = clickedSegment(spec, elements);
        if (found) openDrilldown(found.segment, found.description, found.count);
      },
    },
  };
}

/** A tooltip's heading: the bar's label, or "Week of 14 Dec 2026". */
function tooltipTitle(spec, items) {
  if (!items.length) return "";
  const index = items[0].dataIndex;
  return spec.weekStarts ? "Week of " + formatDate(spec.weekStarts[index]) : spec.labels[index];
}

/** One line of a tooltip, for example "Critical: 3" or "75% (3 of 4 calls reached)". */
function tooltipLine(spec, datasetIndex, index) {
  const dataset = spec.datasets[datasetIndex];
  const value = dataset.data[index];
  if (spec.percent) {
    return value === null
      ? "No calls in the 30 days before this week ended"
      : value + "% (" + dataset.details[index] + ")";
  }
  return (spec.datasets.length > 1 ? dataset.label + ": " : "") + value;
}

/**
 * The drill-down a click asks for: the first clickable bar or point under
 * the pointer, or null when there is none (or its number is 0).
 */
function clickedSegment(spec, elements) {
  const element = (elements || []).find((e) => spec.datasets[e.datasetIndex].clickable);
  if (!element) return null;
  const count = drilldownCount(spec, element.datasetIndex, element.index);
  if (!count) return null;
  const segment = spec.segment(element.index, element.datasetIndex);
  if (!segment) return null;
  return {
    segment: segment,
    count: count,
    description: spec.describeItem(element.index, element.datasetIndex),
  };
}

/** How many rows a drill-down on this bar or point will list. */
function drilldownCount(spec, datasetIndex, index) {
  const dataset = spec.datasets[datasetIndex];
  return dataset.counts ? dataset.counts[index] : dataset.data[index];
}

// ---------------------------------------------------------------------------
// 5. Chart cards
// ---------------------------------------------------------------------------
/**
 * One card: the title and what the chart counts, the chart itself (or a
 * short message when there is nothing to draw), an optional caption, a
 * "Show the numbers" table whose numbers are buttons (the way in for
 * keyboard and screen reader users), and a "Copy chart as PNG" button.
 * Returns { element, canvas }; canvas is null when there is no chart.
 */
function makeChartCard(spec) {
  const card = document.createElement("article");
  card.className = "chart-card";
  card.dataset.chart = spec.id;

  const title = document.createElement("h3");
  title.className = "chart-title";
  title.textContent = spec.title;
  const subtitle = document.createElement("p");
  subtitle.className = "chart-subtitle";
  subtitle.textContent = spec.subtitle;
  card.append(title, subtitle);

  if (spec.emptyText) {
    const empty = document.createElement("p");
    empty.className = "chart-empty";
    empty.textContent = spec.emptyText;
    card.appendChild(empty);
    return { element: card, canvas: null };
  }

  const frame = document.createElement("div");
  frame.className = "chart-frame";
  frame.style.height = chartHeight(spec) + "px";
  const canvas = document.createElement("canvas");
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", spec.ariaLabel);
  frame.appendChild(canvas);
  card.appendChild(frame);

  if (spec.caption) {
    const caption = document.createElement("p");
    caption.className = "chart-caption";
    caption.textContent = spec.caption;
    card.appendChild(caption);
  }

  const actions = document.createElement("div");
  actions.className = "chart-actions";
  actions.append(makeNumbersTable(spec));
  const copy = makeActionButton("Copy chart as PNG", "button-quiet chart-copy-button");
  copy.setAttribute("aria-label", "Copy the " + spec.title + " chart as a PNG picture");
  copy.addEventListener("click", () => copyChartImage(spec));
  actions.append(copy);
  card.appendChild(actions);
  return { element: card, canvas: canvas };
}

/** How tall a chart's frame is, in pixels. */
function chartHeight(spec) {
  if (spec.type !== "hbar") return WEEKLY_CHART_HEIGHT_PX;
  const bars = spec.labels.length;
  return Math.max(MIN_BAR_CHART_HEIGHT_PX, bars * BAR_ROW_HEIGHT_PX + BAR_CHART_PADDING_PX);
}

/**
 * The numbers behind the chart, as a table that opens under "Show the
 * numbers". Each number above 0 is a button that opens the drill-down, with
 * a label that says what it will show, for example "Show 3 patients:
 * Transtibial (below knee)".
 */
function makeNumbersTable(spec) {
  const details = document.createElement("details");
  details.className = "chart-numbers";
  const summary = document.createElement("summary");
  summary.textContent = "Show the numbers";
  details.appendChild(summary);

  const table = document.createElement("table");
  table.className = "numbers-table";
  const head = document.createElement("tr");
  const clickable = spec.datasets
    .map((d, i) => ({ dataset: d, index: i }))
    .filter((entry) => entry.dataset.clickable);
  [spec.weekStarts ? "Week of" : "Label"]
    .concat(clickable.map((entry) => (spec.percent ? "Calls" : entry.dataset.label)))
    .concat(spec.percent ? ["Success rate"] : [])
    .forEach((text) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      head.appendChild(th);
    });
  const thead = document.createElement("thead");
  thead.appendChild(head);
  const tbody = document.createElement("tbody");

  spec.labels.forEach((label, index) => {
    const tr = document.createElement("tr");
    const th = document.createElement("th");
    th.scope = "row";
    th.textContent = spec.weekStarts ? formatDate(spec.weekStarts[index]) : label;
    tr.appendChild(th);
    clickable.forEach((entry) => {
      const td = document.createElement("td");
      td.appendChild(makeCountButton(spec, entry.index, index));
      tr.appendChild(td);
    });
    if (spec.percent) {
      const rate = spec.datasets[0].data[index];
      const td = document.createElement("td");
      td.textContent = rate === null ? "No calls" : rate + "%";
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  });
  table.append(thead, tbody);
  details.appendChild(table);
  return details;
}

/** A number in the table: a button that opens the drill-down, or plain text for 0. */
function makeCountButton(spec, datasetIndex, index) {
  const count = drilldownCount(spec, datasetIndex, index);
  if (!count) {
    const zero = document.createElement("span");
    zero.className = "count-zero";
    zero.textContent = "0";
    return zero;
  }
  const button = document.createElement("button");
  button.type = "button";
  button.className = "count-button";
  button.textContent = String(count);
  const description = spec.describeItem(index, datasetIndex);
  button.setAttribute("aria-label", "Show " + description);
  button.addEventListener("click", () =>
    openDrilldown(spec.segment(index, datasetIndex), description, count)
  );
  return button;
}

// ---------------------------------------------------------------------------
// 6. Data quality line
// ---------------------------------------------------------------------------
/**
 * The amber-edged line under Patient mix: how many active patients have no
 * side, level or cause recorded. Each count is a button that lists them, so
 * a coordinator can open each record and fill the gap.
 */
function renderDataQuality(mix) {
  const counts = mix.not_recorded_counts || {};
  const box = document.getElementById("data-quality");
  box.replaceChildren();
  const gaps = [
    { key: "side", text: "no amputation side recorded" },
    { key: "level", text: "no amputation level recorded" },
    { key: "cause", text: "no amputation cause recorded" },
  ].filter((gap) => counts[gap.key] > 0);

  const title = document.createElement("p");
  title.className = "data-quality-title";
  title.textContent = "Data quality";
  box.appendChild(title);
  box.classList.toggle("is-clean", gaps.length === 0);

  const line = document.createElement("p");
  line.className = "data-quality-line";
  if (gaps.length === 0) {
    // Every active patient either has a level or is counted as missing
    // one, so no levels and no gaps means there are no active patients.
    const anyPatients = (mix.amputation_level_counts || []).length > 0;
    line.textContent = anyPatients
      ? "Every active patient has a side, level and cause recorded."
      : "No active patients yet.";
    box.appendChild(line);
    return;
  }
  gaps.forEach((gap, i) => {
    const count = counts[gap.key];
    const button = document.createElement("button");
    button.type = "button";
    button.className = "link-button";
    const words =
      i === 0
        ? plural(count, "patient") + (count === 1 ? " has " : " have ") + gap.text
        : count + (count === 1 ? " has " : " have ") + gap.text;
    button.textContent = words;
    const description = plural(count, "patient") + " with " + gap.text;
    button.setAttribute("aria-label", "Show the " + description);
    button.addEventListener("click", () =>
      openDrilldown({ chart: "not_recorded", key: gap.key }, description, count)
    );
    line.append(button, document.createTextNode(". "));
  });
  line.append(document.createTextNode("Edit a patient record to fix."));
  box.appendChild(line);
}

// ---------------------------------------------------------------------------
// 7. Date range
// ---------------------------------------------------------------------------
/**
 * The dropdown reloads the charts straight away. "Custom range" shows the
 * From and To boxes instead, and the charts reload when Show is pressed.
 */
function setUpRangeControls() {
  rangeStartField = makeDateField("range-start", "range-error", "");
  rangeEndField = makeDateField("range-end", "range-error", "");
  document.getElementById("range-start-slot").appendChild(rangeStartField.element);
  document.getElementById("range-end-slot").appendChild(rangeEndField.element);

  const select = document.getElementById("range-select");
  select.addEventListener("change", () => {
    const custom = select.value === "custom";
    document.getElementById("range-custom").hidden = !custom;
    if (custom) {
      showRangeError("");
      rangeStartField.input.focus();
      return;
    }
    loadInsights();
  });
  document.getElementById("range-form").addEventListener("submit", (event) => {
    event.preventDefault(); // stay on the page
    loadInsights();
  });
}

/**
 * What to send the server for the chosen range: { options } or { error }.
 * A custom range must have both dates, From on or before To, and To no
 * later than today (the server checks the same rules).
 */
function readRangeOptions() {
  const preset = document.getElementById("range-select").value || "last_90_days";
  if (preset !== "custom") return { options: { preset: preset } };
  const start = rangeStartField.read();
  const end = rangeEndField.read();
  if (start.error || end.error) return { error: start.error || end.error };
  if (!start.value || !end.value) return { error: "Choose both a From date and a To date." };
  if (start.value > end.value) return { error: "The From date must be on or before the To date." };
  if (end.value > todayInSouthAfrica()) return { error: "The To date can't be after today." };
  return { options: { preset: "custom", start_date: start.value, end_date: end.value } };
}

/** Shows a problem with the custom range under the boxes, or hides it for "". */
function showRangeError(message) {
  const line = document.getElementById("range-error");
  line.textContent = message;
  line.hidden = !message;
}

// ---------------------------------------------------------------------------
// 8. Drill-down
// ---------------------------------------------------------------------------
function setUpDrilldownDialog() {
  const dialog = document.getElementById("drilldown");
  document.getElementById("drilldown-close-button").addEventListener("click", closeDrilldown);
  // Escape closes a <dialog> by itself; this tidies up afterwards.
  dialog.addEventListener("close", afterDrilldownClosed);
  // A click on the dimmed backdrop (the dialog element itself, outside
  // the panel) closes it too.
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) closeDrilldown();
  });
}

/**
 * Opens the dialog and asks the server for the rows behind one number.
 * segment is what the server needs ({ chart, key, series }); description
 * and count say what was pressed, for the heading while the list loads.
 */
async function openDrilldown(segment, description, count) {
  const dialog = document.getElementById("drilldown");
  const requestNumber = ++drilldownRequestNumber;
  if (!dialog.open) drilldownReturnFocus = document.activeElement;
  setText("drilldown-title", capitalise(description));
  setText("drilldown-intro", "Loading " + plural(count, "row") + "...");
  document.getElementById("drilldown-list").replaceChildren();
  if (!dialog.open) {
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      // A browser without <dialog> support: show it as an ordinary box.
      dialog.open = true;
      dialog.setAttribute("open", "");
    }
  }
  document.getElementById("drilldown-close-button").focus();

  try {
    const answer = await postToServer({
      action: "getInsightsDrilldown",
      options: loadedOptions,
      segment: segment,
    });
    if (requestNumber !== drilldownRequestNumber) return; // closed, or another was pressed
    renderDrilldown(answer);
  } catch (err) {
    if (requestNumber !== drilldownRequestNumber) return;
    if (err.code === "auth_required" || err.code === "not_allowed") {
      closeDrilldown();
      showLoadError(err);
      return;
    }
    setText("drilldown-intro", "The list could not load. " + err.message);
  }
}

/** Fills the dialog with the server's rows. */
function renderDrilldown(answer) {
  const rows = answer.rows || [];
  setText(
    "drilldown-intro",
    rows.length === 0
      ? "Nobody is behind this number any more. The chart may be out of date: change the date " +
          "range or reload the page."
      : countWithNoun(rows.length, answer.kind) + ", A to Z. Press a name to open their record."
  );
  const list = document.getElementById("drilldown-list");
  list.replaceChildren(...rows.map((row) => makeDrilldownItem(answer.kind, row)));
}

/** One row of the drill-down: the name (a link to the record), what it is about, then the phone. */
function makeDrilldownItem(kind, row) {
  const item = document.createElement("li");
  item.className = "detail-item";

  const top = document.createElement("div");
  top.className = "detail-item-top";
  const name = document.createElement("a");
  name.className = "patient-link detail-name";
  name.href = patientPageUrl(row.patient_id);
  name.textContent = row.full_name || "Unnamed patient";
  const about = document.createElement("span");
  about.className = "detail-when";
  about.textContent = drilldownAbout(kind, row);
  top.append(name, about);

  const meta = document.createElement("div");
  meta.className = "detail-meta";
  const extra = drilldownExtra(kind, row);
  meta.append(
    makePhoneLink(row.primary_phone),
    document.createTextNode(
      " · " + (row.assigned_practitioner || "Not assigned") + (extra ? " · " + extra : "")
    )
  );
  item.append(top, meta);
  return item;
}

/** The short line beside the name: what this row is about. */
function drilldownAbout(kind, row) {
  if (kind === "devices") {
    return row.device_type + (row.side && row.side !== "Not applicable" ? ", " + row.side : "");
  }
  if (kind === "calls") {
    const results = { yes: "reached", partial: "partly reached", no: "not reached" };
    return (
      "Called " +
      formatDate(row.contact_attempted_date) +
      ": " +
      (results[row.contact_successful] || "result not recorded")
    );
  }
  if (kind === "followups") {
    return formatFollowupType(row.followup_type) + ", due " + formatDate(row.scheduled_date);
  }
  return capitalise((row.patient_status || "no status").replace(/_/g, " "));
}

/** The extra detail after the phone and practitioner, if any. */
function drilldownExtra(kind, row) {
  if (kind === "devices") {
    const reason =
      row.status_reason && row.status_reason !== "Not applicable" ? ": " + row.status_reason : "";
    const when = row.status_change_date ? " on " + formatDate(row.status_change_date) : "";
    return row.device_status + reason + when;
  }
  if (kind === "calls") return formatFollowupType(row.followup_type);
  if (kind === "followups") {
    return row.reached_date ? "Reached " + formatDate(row.reached_date) : "Not reached yet";
  }
  return "";
}

function closeDrilldown() {
  const dialog = document.getElementById("drilldown");
  if (!dialog.open) return;
  if (typeof dialog.close === "function") {
    dialog.close(); // fires "close", which calls afterDrilldownClosed
    return;
  }
  // A browser without <dialog> support.
  dialog.open = false;
  dialog.removeAttribute("open");
  afterDrilldownClosed();
}

/** Ignores any answer still on its way, and puts focus back where it was. */
function afterDrilldownClosed() {
  drilldownRequestNumber++;
  if (drilldownReturnFocus && drilldownReturnFocus.isConnected) drilldownReturnFocus.focus();
  drilldownReturnFocus = null;
}

// ---------------------------------------------------------------------------
// 9. Copy a chart as a PNG picture
// ---------------------------------------------------------------------------
/**
 * Puts the chart on the clipboard as a picture, on a white background with
 * its title and date range above it, ready to paste into slides or a chat.
 * Browsers that can't copy pictures (older Firefox) download a PNG file
 * instead. Nothing leaves the computer either way.
 */
function copyChartImage(spec) {
  const chart = charts.get(spec.id);
  if (!chart) return;
  const blob = chartImageBlob(chart, spec);
  if (
    navigator.clipboard &&
    typeof navigator.clipboard.write === "function" &&
    window.ClipboardItem
  ) {
    // The picture is handed over as a promise, so the copy still counts as
    // part of the click (Safari refuses a copy that starts later).
    navigator.clipboard
      .write([new window.ClipboardItem({ "image/png": blob })])
      .then(() =>
        showToast("Chart copied. Paste it into your slides, document or chat.", "success")
      )
      .catch(() => downloadChartImage(blob, spec));
    return;
  }
  downloadChartImage(blob, spec);
}

/** The picture as a PNG: a promise of a Blob. */
function chartImageBlob(chart, spec) {
  const source = chart.canvas;
  const ratio = source.width / (source.clientWidth || source.width);
  const pad = Math.round(24 * ratio);
  const heading = Math.round(64 * ratio);
  const canvas = document.createElement("canvas");
  canvas.width = source.width + pad * 2;
  canvas.height = source.height + heading + pad;
  const context = canvas.getContext("2d");
  context.fillStyle = BRAND.cardWhite;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = BRAND.deepAtlantic;
  context.font = "600 " + Math.round(20 * ratio) + 'px "Archivo", sans-serif';
  context.fillText(spec.title, pad, pad + Math.round(18 * ratio));
  context.fillStyle = BRAND.mutedGrey;
  context.font = Math.round(13 * ratio) + 'px "Public Sans", sans-serif';
  context.fillText(
    TENANT_NAME + " · " + document.getElementById("range-label").textContent,
    pad,
    pad + Math.round(42 * ratio)
  );
  context.drawImage(source, pad, heading);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

/** Saves the picture as a file, for browsers that can't copy pictures. */
function downloadChartImage(blobPromise, spec) {
  blobPromise.then((blob) => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = "insights-" + spec.id.replace(/_/g, "-") + ".png";
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    showToast("Your browser can't copy pictures, so the chart was saved as a PNG file.", "success");
  });
}

// ---------------------------------------------------------------------------
// 10. Small helpers
// ---------------------------------------------------------------------------
/** The brand colour for the nth series (0 is Deep Atlantic), going round again after six. */
function colourInSequence(n) {
  return CHART_COLOUR_SEQUENCE[n % CHART_COLOUR_SEQUENCE.length];
}

/** "diabetes" becomes "Diabetes". */
function capitalise(text) {
  const value = String(text || "");
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** "2026-12-14" becomes "14 Dec", for the weekly charts' axis. */
function formatShortDate(isoDay) {
  return formatDate(isoDay).replace(/ \d{4}$/, "");
}

/** "3 patients", "1 device", "2 follow-ups". */
function countWithNoun(count, noun) {
  const words = DRILLDOWN_NOUNS[noun] || [noun, noun];
  return count + " " + (count === 1 ? words[0] : words[1]);
}

/**
 * Splits a long label over two lines (Chart.js draws an array as lines), at
 * " (" or " / " if it has one, or else at the last space before the limit.
 * "Transtibial (below knee)" becomes ["Transtibial", "(below knee)"], and
 * "Through knee / Knee disarticulation" ["Through knee", "Knee disarticulation"].
 */
function wrapLabel(label) {
  const text = String(label);
  if (text.length <= LABEL_WRAP_AT) return text;
  const bracket = text.indexOf(" (");
  if (bracket > 0) return [text.slice(0, bracket), text.slice(bracket + 1)];
  const slash = text.indexOf(" / ");
  if (slash > 0) return [text.slice(0, slash), text.slice(slash + 3)];
  const space = text.lastIndexOf(" ", LABEL_WRAP_AT);
  return space > 0 ? [text.slice(0, space), text.slice(space + 1)] : text;
}
