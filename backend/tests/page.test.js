/**
 * Offline tests for the dashboard page's own logic in app.js (the file the
 * browser runs), as opposed to the backend tests next to this file.
 *
 * app.js expects a browser: as soon as it loads it looks up page elements and
 * starts loading Google's sign-in library. Here it is loaded into a separate
 * Node "context" (a sandbox) with a pretend `document` that answers every
 * lookup with a blank element and does nothing. That is enough for app.js to
 * load without errors, and then the plain functions inside it (the ones that
 * only turn data into other data) can be called and checked. Nothing is drawn
 * and no network call is made.
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const APP_PATH = path.join(__dirname, "..", "..", "app.js");

/** A blank page element that accepts anything app.js does to it at start-up. */
function fakeElement() {
  return {
    hidden: false,
    textContent: "",
    addEventListener() {},
    appendChild() {},
    setAttribute() {},
  };
}

/** Loads app.js into a sandbox and returns the sandbox, to reach its functions. */
function loadPage() {
  const sandbox = vm.createContext({
    window: {},
    document: {
      getElementById: () => fakeElement(),
      querySelectorAll: () => [],
      createElement: () => fakeElement(),
      head: fakeElement(),
    },
  });
  vm.runInContext(fs.readFileSync(APP_PATH, "utf8"), sandbox, { filename: "app.js" });
  return sandbox;
}

/**
 * Values made inside the sandbox are built from the sandbox's own copy of
 * Object, so assert.deepEqual would call them different from the same values
 * made here. A JSON round trip turns them into ordinary Node values.
 */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const page = loadPage();

/** One row as the server sends it in any of the three lists. */
function serverRow(name, extra) {
  return Object.assign(
    {
      patient_id: "id-" + name,
      full_name: name,
      primary_phone: "0820000000",
      assigned_practitioner: "Dr A",
      followup_type: "week_2",
      scheduled_date: "2026-12-20",
    },
    extra
  );
}

test("page 1. contact table: late rows first, then due soon rows, sorted most urgent first", () => {
  const rows = page.contactTableRows({
    overdue_patients: [
      serverRow("Bongi", { days_overdue: 30, tier: "in_trouble" }),
      serverRow("Alice", { days_overdue: 9, tier: "overdue" }),
    ],
    recently_due_patients: [serverRow("Thabo", { days_late: 4 })],
    due_soon_patients: [
      serverRow("Grace", { days_until: 0 }),
      serverRow("Musa", { days_until: 3 }),
    ],
  });
  assert.deepEqual(
    plain(rows).map((r) => [r.full_name, r.days_late, r.status]),
    [
      ["Bongi", 30, "in_trouble"],
      ["Alice", 9, "overdue"],
      ["Thabo", 4, "recently_due"],
      ["Grace", 0, "due_soon"],
      ["Musa", -3, "due_soon"],
    ]
  );
  // Due today is a plain 0, not JavaScript's "negative zero" (which would
  // print as "0" but fail some comparisons).
  assert.ok(Object.is(rows[3].days_late, 0));
});

test("page 2. a due soon row keeps what the Called and Attempted buttons send", () => {
  const [row] = page.contactTableRows({
    due_soon_patients: [serverRow("Grace", { followup_type: "week_6", days_until: 3 })],
  });
  assert.equal(row.patient_id, "id-Grace");
  assert.equal(row.followup_type, "week_6");
  assert.equal(row.scheduled_date, "2026-12-20");
});

test("page 3. a list the web app does not send is treated as empty", () => {
  // An older deployment of the web app might leave a list out.
  assert.deepEqual(plain(page.contactTableRows({})), []);
  assert.deepEqual(
    plain(
      page.contactTableRows({ due_soon_patients: [serverRow("Grace", { days_until: 1 })] })
    ).map((r) => r.full_name),
    ["Grace"]
  );
});

test("page 4. the When column reads in words, late or not yet due", () => {
  assert.equal(page.describeWhen(12), "12 days late");
  assert.equal(page.describeWhen(1), "1 day late");
  assert.equal(page.describeWhen(0), "Due today");
  assert.equal(page.describeWhen(-1), "Due in 1 day");
  assert.equal(page.describeWhen(-3), "Due in 3 days");
});

test("page 5. every status the table can show has a badge", () => {
  const badges = plain(vm.runInContext("STATUS_BADGES", page));
  ["in_trouble", "overdue", "recently_due", "due_soon"].forEach((status) => {
    assert.ok(badges[status], "no badge for " + status);
  });
  assert.deepEqual(badges.due_soon, { label: "Due soon", className: "badge-due-soon" });
  // The CSS rule for the new badge exists.
  const css = fs.readFileSync(path.join(__dirname, "..", "..", "style.css"), "utf8");
  assert.match(css, /\.badge-due-soon\s*\{/);
});
