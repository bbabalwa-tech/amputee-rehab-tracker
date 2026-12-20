/**
 * Offline tests for the dashboard page's own logic in app.js (the file the
 * browser runs), as opposed to the backend tests next to this file.
 *
 * app.js expects a browser: as soon as it loads it looks up page elements and
 * starts loading Google's sign-in library. Here it is loaded into a separate
 * Node "context" (a sandbox) with a small pretend page from fake-dom.js. That
 * is enough for app.js to load without errors. Then the plain functions
 * inside it (the ones that only turn data into other data) can be called and
 * checked, and the table can be built and clicked through. Nothing is drawn,
 * and the network call is replaced by a stand-in, so nothing is sent.
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { makeDocument, dispatch, click, pressKey } = require("./fake-dom");

const SHARED_PATH = path.join(__dirname, "..", "..", "shared.js");
const APP_PATH = path.join(__dirname, "..", "..", "app.js");

/**
 * Loads shared.js and app.js into a sandbox with a fresh pretend page and returns the
 * sandbox, to reach its functions, and the page's document. setTimeout is
 * replaced by a list the test can run on demand (timers.flush()), so a test
 * never has to wait for real time to pass.
 */
function loadPage() {
  const document = makeDocument();
  const timers = {
    pending: [],
    flush() {
      const due = this.pending;
      this.pending = [];
      due.forEach((callback) => callback());
    },
  };
  const sandbox = vm.createContext({
    window: {},
    document,
    Option: document.Option,
    setTimeout: (callback) => {
      timers.pending.push(callback);
      return timers.pending.length;
    },
    clearTimeout: () => {},
  });
  // The same order as the <script> tags in index.html: shared.js first.
  vm.runInContext(fs.readFileSync(SHARED_PATH, "utf8"), sandbox, { filename: "shared.js" });
  vm.runInContext(fs.readFileSync(APP_PATH, "utf8"), sandbox, { filename: "app.js" });
  return { page: sandbox, document, timers };
}

/**
 * Values made inside the sandbox are built from the sandbox's own copy of
 * Object, so assert.deepEqual would call them different from the same values
 * made here. A JSON round trip turns them into ordinary Node values.
 */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

const { page } = loadPage();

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
      serverRow("Bongi", { days_overdue: 30, tier: "critical" }),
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
      ["Bongi", 30, "critical"],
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

test("page 2. a due soon row keeps what the Log call button sends", () => {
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
  ["critical", "overdue", "recently_due", "due_soon"].forEach((status) => {
    assert.ok(badges[status], "no badge for " + status);
  });
  assert.deepEqual(badges.due_soon, { label: "Due soon", className: "badge-due-soon" });
  // The CSS rule for the new badge exists.
  const css = fs.readFileSync(path.join(__dirname, "..", "..", "style.css"), "utf8");
  assert.match(css, /\.badge-due-soon\s*\{/);
});

// ---------------------------------------------------------------------------
// The Log call button and its "Did you reach them?" question
// ---------------------------------------------------------------------------

/** Three rows like today's demo data: one late, one recently due, one due soon. */
function demoRows() {
  return {
    overdue_patients: [serverRow("DEMO Ayanda Mthembu", { days_overdue: 30, tier: "critical" })],
    recently_due_patients: [serverRow("DEMO Themba Nkosi", { days_late: 3 })],
    due_soon_patients: [serverRow("DEMO Grace Adams", { days_until: 2 })],
  };
}

/**
 * A fresh page with the contact table built. The network call is replaced:
 * each request is recorded in `sent` and waits until the test calls
 * serverSays.ok() or serverSays.fail(message).
 */
function tablePage() {
  const loaded = loadPage();
  const { page, document } = loaded;
  const sent = [];
  const waiting = [];
  page.postToServer = (body) => {
    sent.push(plain(body));
    return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  };
  loaded.refreshes = 0;
  page.refreshInBackground = () => {
    loaded.refreshes++;
  };
  document.getElementById("search-input").value = "";
  document.getElementById("practitioner-filter").value = "";
  page.renderContactTable(page.contactTableRows(demoRows()));

  const tbody = document.getElementById("overdue-rows");
  return Object.assign(loaded, {
    sent,
    tbody,
    rows: () => tbody.children,
    toast: document.getElementById("toast"),
    openPrompts: () => tbody.querySelectorAll(".call-prompt"),
    serverSays: {
      // Lets app.js finish what it does after the answer (the code after
      // "await") before the test checks the page.
      ok: () => settle(waiting.shift().resolve({ ok: true })),
      fail: (message) => settle(waiting.shift().reject(new Error(message))),
    },
  });
}

function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

/** The question's buttons, by their visible label. */
function answerButton(prompt, label) {
  return prompt.querySelectorAll("button").find((b) => b.textContent === label);
}

test("page 6. each row has one neutral Log call button and no other action to press", () => {
  const t = tablePage();
  assert.equal(t.rows().length, 3);
  t.rows().forEach((tr) => {
    // The "i" beside a Critical badge only explains; it saves nothing.
    const buttons = tr
      .querySelectorAll("button")
      .filter((b) => !b.classList.contains("info-tip-button"));
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].textContent, "Log call");
    assert.ok(buttons[0].classList.contains("log-call-button"));
    assert.ok(!buttons[0].classList.contains("action-called"), "no green Called style");
  });
  assert.equal(
    t.rows()[0].querySelector(".log-call-button").getAttribute("aria-label"),
    "Log call for DEMO Ayanda Mthembu"
  );
});

test("page 7. Log call opens the question inside the row, with Reached focused", () => {
  const t = tablePage();
  const tr = t.rows()[0];
  click(tr.querySelector(".log-call-button"));

  const prompt = tr.querySelector(".call-prompt");
  assert.ok(prompt, "the question opened in this row");
  assert.equal(tr.querySelector(".log-call-button"), null, "the Log call button made way for it");
  assert.equal(prompt.getAttribute("role"), "group");
  assert.equal(prompt.getAttribute("aria-label"), "Log call for DEMO Ayanda Mthembu");
  assert.equal(prompt.querySelector(".call-question").textContent, "Did you reach them?");

  // Four buttons, in the order Tab moves through them, each naming the patient.
  const buttons = prompt.querySelectorAll("button");
  assert.deepEqual(
    buttons.map((b) => b.textContent),
    ["Reached", "Partly", "No answer", "Cancel"]
  );
  assert.deepEqual(
    buttons.map((b) => b.getAttribute("aria-label")),
    [
      "Reached, DEMO Ayanda Mthembu",
      "Partly, DEMO Ayanda Mthembu",
      "No answer, DEMO Ayanda Mthembu",
      "Cancel, DEMO Ayanda Mthembu",
    ]
  );
  assert.equal(t.document.activeElement, buttons[0], "Reached has keyboard focus");
});

test("page 8. keyboard: Enter on Log call, then Enter again, saves Reached", () => {
  const t = tablePage();
  t.rows()[1].querySelector(".log-call-button").focus();
  pressKey(t.document, "Enter");
  pressKey(t.document, "Enter");

  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].action, "addFollowup");
  const followup = t.sent[0].followup;
  assert.equal(followup.patient_id, "id-DEMO Themba Nkosi");
  assert.equal(followup.followup_type, "week_2");
  assert.equal(followup.scheduled_date, "2026-12-20");
  assert.equal(followup.contact_successful, "yes");
  assert.equal(followup.contact_method, "phone");
  assert.match(followup.contact_attempted_date, /^\d{4}-\d{2}-\d{2}$/);
});

test("page 9. Reached, Partly and No answer save yes, partial and no", () => {
  [
    ["Reached", "yes"],
    ["Partly", "partial"],
    ["No answer", "no"],
  ].forEach(([label, saved]) => {
    const t = tablePage();
    const tr = t.rows()[0];
    click(tr.querySelector(".log-call-button"));
    click(answerButton(tr.querySelector(".call-prompt"), label));
    assert.equal(t.sent.length, 1, label);
    assert.equal(t.sent[0].followup.contact_successful, saved, label);
  });
});

test("page 10. holding Enter down does not save Reached by itself", () => {
  const t = tablePage();
  t.rows()[0].querySelector(".log-call-button").focus();
  pressKey(t.document, "Enter"); // opens the question, focus moves to Reached
  pressKey(t.document, "Enter", { repeat: true }); // the key is still held down
  assert.equal(t.sent.length, 0);
  assert.equal(t.openPrompts().length, 1);
});

test("page 11. while saving: buttons disabled, spinner on the pressed one, nothing closes it", () => {
  const t = tablePage();
  const tr = t.rows()[0];
  click(tr.querySelector(".log-call-button"));
  const prompt = tr.querySelector(".call-prompt");
  const partly = answerButton(prompt, "Partly");
  click(partly);

  prompt.querySelectorAll("button").forEach((b) => assert.ok(b.disabled, b.textContent));
  assert.ok(partly.classList.contains("is-busy"));
  assert.equal(partly.getAttribute("aria-busy"), "true");
  assert.ok(!answerButton(prompt, "Reached").classList.contains("is-busy"));

  // Escape, a click outside, Cancel and another row's Log call all wait.
  pressKey(t.document, "Escape");
  click(t.document.getElementById("search-input"));
  click(answerButton(prompt, "Cancel"));
  click(t.rows()[1].querySelector(".log-call-button"));
  assert.deepEqual(t.openPrompts(), [prompt]);
  assert.equal(t.sent.length, 1, "still only one request");
});

test("page 12. Reached saved: success toast, the row fades out, focus moves to the next row", async () => {
  const t = tablePage();
  const [first, second] = t.rows();
  click(first.querySelector(".log-call-button"));
  click(answerButton(first.querySelector(".call-prompt"), "Reached"));
  await t.serverSays.ok();

  assert.equal(t.toast.textContent, "Saved: DEMO Ayanda Mthembu was reached.");
  assert.ok(t.toast.classList.contains("toast-success"));
  assert.ok(first.classList.contains("row-leaving"));
  assert.equal(t.refreshes, 1, "fresh numbers were asked for");
  assert.equal(vm.runInContext("callPrompt", t.page), null);

  t.timers.flush(); // the fade-out finishes
  assert.equal(t.rows().length, 2);
  assert.ok(!t.tbody.contains(first));
  assert.equal(t.document.activeElement, second.querySelector(".log-call-button"));
});

test("page 13. Partly or No answer saved: the row stays with a fresh, focused Log call button", async () => {
  for (const [label, words] of [
    ["Partly", "Saved: DEMO Grace Adams was partly reached."],
    ["No answer", "Saved: no answer from DEMO Grace Adams."],
  ]) {
    const t = tablePage();
    const tr = t.rows()[2];
    click(tr.querySelector(".log-call-button"));
    click(answerButton(tr.querySelector(".call-prompt"), label));
    await t.serverSays.ok();

    assert.equal(t.rows().length, 3, label);
    assert.ok(!tr.classList.contains("row-leaving"), label);
    assert.equal(tr.querySelector(".call-prompt"), null, label + ": question closed");
    const fresh = tr.querySelector(".log-call-button");
    assert.ok(fresh, label + ": Log call is back");
    assert.equal(t.document.activeElement, fresh, label);
    assert.ok(t.toast.textContent.startsWith(words), t.toast.textContent);
    assert.ok(t.toast.textContent.endsWith("They stay on the list until they are reached."));
    assert.equal(t.refreshes, 1, label);
  }
});

test("page 14. a failed save shows an error and keeps the question open to try again", async () => {
  const t = tablePage();
  const tr = t.rows()[0];
  click(tr.querySelector(".log-call-button"));
  const prompt = tr.querySelector(".call-prompt");
  const noAnswer = answerButton(prompt, "No answer");
  click(noAnswer);
  await t.serverSays.fail("Could not reach the server.");

  assert.equal(t.toast.textContent, "Not saved: Could not reach the server.");
  assert.ok(t.toast.classList.contains("toast-error"));
  assert.equal(tr.querySelector(".call-prompt"), prompt, "still open");
  prompt.querySelectorAll("button").forEach((b) => assert.ok(!b.disabled, b.textContent));
  assert.ok(!noAnswer.classList.contains("is-busy"));
  assert.equal(noAnswer.getAttribute("aria-busy"), null);
  assert.equal(t.document.activeElement, noAnswer, "focus is back on the pressed answer");
  assert.equal(t.refreshes, 0);

  // Trying again works.
  click(noAnswer);
  await t.serverSays.ok();
  assert.equal(t.sent.length, 2);
  assert.equal(tr.querySelector(".call-prompt"), null);
});

test("page 15. Cancel and Escape close the question, save nothing and return focus", () => {
  for (const close of ["Cancel", "Escape"]) {
    const t = tablePage();
    const tr = t.rows()[0];
    click(tr.querySelector(".log-call-button"));
    if (close === "Cancel") click(answerButton(tr.querySelector(".call-prompt"), "Cancel"));
    else pressKey(t.document, "Escape");

    assert.equal(t.sent.length, 0, close);
    assert.equal(t.openPrompts().length, 0, close);
    assert.equal(t.document.activeElement, tr.querySelector(".log-call-button"), close);
  }
});

test("page 16. a click outside closes the question; a click inside or the opening click does not", () => {
  const t = tablePage();
  const tr = t.rows()[0];
  click(tr.querySelector(".log-call-button")); // this click also reaches the page
  const prompt = tr.querySelector(".call-prompt");
  assert.equal(t.openPrompts().length, 1, "the opening click did not close it");

  click(prompt.querySelector(".call-question"));
  assert.equal(t.openPrompts().length, 1, "a click inside keeps it open");

  const search = t.document.getElementById("search-input");
  search.focus();
  click(search);
  assert.equal(t.openPrompts().length, 0);
  assert.ok(tr.querySelector(".log-call-button"));
  assert.equal(t.document.activeElement, search, "focus stays where the person clicked");
  assert.equal(t.sent.length, 0);
});

test("page 17. only one question is open at a time", () => {
  const t = tablePage();
  const [first, second] = t.rows();
  click(first.querySelector(".log-call-button"));
  click(second.querySelector(".log-call-button"));
  assert.equal(t.openPrompts().length, 1);
  assert.ok(second.querySelector(".call-prompt"));
  assert.ok(first.querySelector(".log-call-button"), "the first row has its button back");
});

test("page 18. fresh numbers arriving keep an open question, and drop one whose row is gone", () => {
  const t = tablePage();
  click(t.rows()[1].querySelector(".log-call-button"));
  const prompt = t.openPrompts()[0];
  const reached = t.document.activeElement;

  // The table is rebuilt with the same rows: the same question moves across.
  t.page.renderContactTable(t.page.contactTableRows(demoRows()));
  assert.ok(t.rows()[1].contains(prompt));
  assert.equal(t.document.activeElement, reached);
  assert.equal(t.rows()[1].querySelector(".log-call-button"), null);

  // Rebuilt without that row (someone else logged the call): the question goes.
  const withoutThemba = Object.assign(demoRows(), { recently_due_patients: [] });
  t.page.renderContactTable(t.page.contactTableRows(withoutThemba));
  assert.equal(t.openPrompts().length, 0);
  assert.equal(vm.runInContext("callPrompt", t.page), null);
});

test("page 19. the old green and amber button styles are gone and buttons are thumb-sized", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "..", "style.css"), "utf8");
  assert.doesNotMatch(css, /\.action-called|\.action-attempted|\.attempt-prompt/);
  const actionButton = /\.action-button\s*\{([^}]*)\}/.exec(css)[1];
  assert.match(actionButton, /min-height:\s*2\.75rem/); // 44px
  assert.doesNotMatch(actionButton, /green/);
});

// ---------------------------------------------------------------------------
// The Critical label and its info tip
// ---------------------------------------------------------------------------

/** The info tip in the first table row (Ayanda, 30 days late: critical). */
function criticalRowTip(t) {
  return t.rows()[0].querySelector(".info-tip");
}

test("page 20. a Critical row has an info tip that explains it; other rows have none", () => {
  const t = tablePage();
  const badge = t.rows()[0].querySelector(".badge");
  assert.equal(badge.textContent, "Critical");
  assert.equal(badge.className, "badge badge-critical");
  assert.equal(t.rows()[1].querySelector(".info-tip"), null, "recently due row");
  assert.equal(t.rows()[2].querySelector(".info-tip"), null, "due soon row");

  const tip = criticalRowTip(t);
  const button = tip.querySelector(".info-tip-button");
  const text = tip.querySelector(".info-tip-text");
  assert.equal(button.tagName, "BUTTON", "a real button, so the keyboard can reach it");
  assert.equal(button.getAttribute("aria-label"), "What critical means");
  assert.equal(button.getAttribute("aria-describedby"), text.id);
  assert.equal(text.getAttribute("role"), "tooltip");
  assert.equal(
    text.textContent,
    "More than 21 days past this scheduled check-in, with no successful contact logged for " +
      "it. The Eastern Cape 2026 study found most prosthesis abandonment came from poor " +
      "socket fit and damaged parts, which regular contact can catch early."
  );
  assert.match(text.textContent, /Eastern Cape 2026 study/);
  assert.doesNotMatch(text.textContent, /[\u2013\u2014]/, "no en or em dashes");

  // The overdue tile gets the same tip, beside the tile button.
  const tileTip = t.document.getElementById("critical-tile-tip").querySelector(".info-tip");
  assert.ok(tileTip, "the overdue tile has an info tip");
  assert.equal(tileTip.querySelector(".info-tip-text").textContent, text.textContent);
});

test("page 21. the tip shows on hover, focus or tap, and Escape or a tap elsewhere hides it", () => {
  const t = tablePage();
  const tip = criticalRowTip(t);
  const button = tip.querySelector(".info-tip-button");
  const shown = () => tip.classList.contains("is-shown");

  dispatch(tip, "mouseenter");
  assert.ok(shown(), "hover shows it");
  dispatch(tip, "mouseleave");
  assert.ok(!shown(), "moving the mouse away hides it");

  button.focus();
  dispatch(button, "focus");
  assert.ok(shown(), "keyboard focus shows it");
  dispatch(tip, "mouseleave");
  assert.ok(shown(), "still shown while it has focus");
  pressKey(t.document, "Escape");
  assert.ok(!shown(), "Escape hides it");
  assert.equal(t.document.activeElement, button, "focus stays on the i");

  click(button);
  assert.ok(shown(), "a tap shows it");
  click(t.document.getElementById("search-input"));
  assert.ok(!shown(), "a tap elsewhere hides it");
});

test("page 22. Escape with a tip showing closes only the tip, not an open Log call question", () => {
  const t = tablePage();
  click(t.rows()[0].querySelector(".log-call-button"));
  assert.equal(t.openPrompts().length, 1);
  dispatch(criticalRowTip(t), "mouseenter");
  pressKey(t.document, "Escape");
  assert.ok(!criticalRowTip(t).classList.contains("is-shown"));
  assert.equal(t.openPrompts().length, 1, "the question is still open");
  pressKey(t.document, "Escape");
  assert.equal(t.openPrompts().length, 0, "a second Escape closes the question");
});

test("page 23. the overdue tile shows the live critical count, and nothing for an older web app", () => {
  const t = tablePage();
  const data = Object.assign(demoRows(), {
    total_active_patients: 12,
    due_soon: 1,
    recently_due: 1,
    overdue_count: 5,
    critical_count: 4,
    contact_success_rate_30d: 100,
  });
  t.page.renderDashboard(data);
  assert.equal(t.document.getElementById("critical-note").textContent, "4 critical");

  // A web app still on v6 sends no critical_count (it used the old name).
  const older = Object.assign({}, data);
  delete older.critical_count;
  t.page.renderDashboard(older);
  assert.equal(t.document.getElementById("critical-note").textContent, "");
});

// ---------------------------------------------------------------------------
// The "Total active patients" tile: every active patient, with a search box
// ---------------------------------------------------------------------------
/** A dashboard answer whose all-patients list holds these rows. */
function withAllActive(rows) {
  return Object.assign(demoRows(), {
    total_active_patients: rows.length,
    due_soon: 1,
    recently_due: 1,
    overdue_count: 1,
    critical_count: 1,
    contact_success_rate_30d: 100,
    all_active_patients: rows,
  });
}

const ALL_ACTIVE = [
  {
    patient_id: "p1",
    full_name: "Johannes van Wyk",
    primary_phone: "082 111 2222",
    assigned_practitioner: "Dr Naidoo",
  },
  {
    patient_id: "p2",
    full_name: "Lerato Mokoena",
    primary_phone: "0733334444",
    assigned_practitioner: "Sister Dube",
  },
  { patient_id: "p3", full_name: "Sipho Khumalo", primary_phone: "", assigned_practitioner: "" },
];

/** Opens the all-patients panel on a fresh page and returns handy lookups. */
function allActivePage(rows) {
  const t = tablePage();
  t.page.renderDashboard(withAllActive(rows || ALL_ACTIVE));
  t.page.togglePanel("all-active");
  const list = t.document.getElementById("detail-list");
  return Object.assign(t, {
    list,
    shownNames: () => list.children.filter((li) => !li.hidden).map((li) => li.textContent),
    search(text) {
      t.document.getElementById("detail-search-input").value = text;
      dispatch(t.document.getElementById("detail-search-input"), "input");
      t.timers.flush();
    },
  });
}

test("page 24. Total active patients opens every active patient, each name linking to their record", () => {
  const t = allActivePage();
  assert.equal(t.document.getElementById("detail-title").textContent, "All active patients");
  assert.equal(t.list.children.length, 3);
  assert.equal(t.document.getElementById("detail-search").hidden, false);
  assert.ok(t.list.classList.contains("detail-list-scroll"));

  const first = t.list.children[0];
  const link = first.querySelector(".patient-link");
  assert.equal(link.textContent, "Johannes van Wyk");
  assert.equal(link.href, "patient.html?id=p1");
  // The phone is tappable, with the spaces taken out of the tel: address.
  const phone = first.querySelectorAll("a").find((a) => a.href.startsWith("tel:"));
  assert.equal(phone.href, "tel:0821112222");
  assert.ok(first.textContent.includes("Dr Naidoo"));

  // No phone and no practitioner read as words, not blanks.
  assert.ok(t.list.children[2].textContent.includes("No number"));
  assert.ok(t.list.children[2].textContent.includes("Not assigned"));
});

test("page 25. the panel search finds by name, phone (spaces ignored) or practitioner, ignoring capitals", () => {
  const t = allActivePage();
  const count = t.document.getElementById("detail-search-count");
  const noMatch = t.document.getElementById("detail-no-match");

  t.search("MOKOENA");
  assert.equal(t.shownNames().length, 1);
  assert.ok(t.shownNames()[0].startsWith("Lerato Mokoena"));
  assert.equal(count.textContent, "Showing 1 of 3");

  t.search("van wyk");
  assert.ok(t.shownNames()[0].startsWith("Johannes van Wyk"));

  t.search("0821112"); // typed without the spaces the Sheet has
  assert.ok(t.shownNames()[0].startsWith("Johannes van Wyk"));

  t.search("sister dube");
  assert.ok(t.shownNames()[0].startsWith("Lerato Mokoena"));

  t.search("nobody like this");
  assert.equal(t.shownNames().length, 0);
  assert.equal(noMatch.hidden, false);

  t.search("");
  assert.equal(t.shownNames().length, 3);
  assert.equal(noMatch.hidden, true);
  assert.equal(count.textContent, "");
});

test("page 26. the search is kept when fresh numbers arrive, and cleared when the panel is opened again", () => {
  const t = allActivePage();
  t.search("khumalo");
  assert.equal(t.shownNames().length, 1);

  // A call saved from the table refreshes the dashboard while the panel is open.
  t.page.renderDashboard(withAllActive(ALL_ACTIVE));
  assert.equal(t.shownNames().length, 1, "still filtered after the refresh");

  t.page.togglePanel("all-active"); // pressing the tile again closes the panel
  t.page.togglePanel("all-active"); // and pressing it once more opens it fresh
  assert.equal(t.document.getElementById("detail-search-input").value, "");
  assert.equal(t.shownNames().length, 3);
});

test("page 27. the search box is only on the all-patients panel", () => {
  const t = allActivePage();
  t.page.togglePanel("overdue");
  assert.equal(t.document.getElementById("detail-search").hidden, true);
  assert.equal(t.list.classList.contains("detail-list-scroll"), false);
});

test("page 28. an older web app without the list, or a clinic with no active patients, gets a plain message", () => {
  const older = tablePage();
  const data = withAllActive([]);
  delete data.all_active_patients;
  older.page.renderDashboard(data);
  older.page.togglePanel("all-active");
  assert.equal(
    older.document.getElementById("detail-intro").textContent,
    "This list appears once the updated web app is deployed."
  );
  assert.equal(older.document.getElementById("detail-search").hidden, true);

  const empty = allActivePage([]);
  assert.equal(
    empty.document.getElementById("detail-intro").textContent,
    "No active patients yet."
  );
  assert.equal(empty.document.getElementById("detail-search").hidden, true);
});
