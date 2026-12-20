/**
 * Offline tests for the patient record page (patient.js), and for the
 * patient name links and kept sign-in it shares with the dashboard.
 *
 * Like page.test.js, the page's scripts are loaded into a sandbox with the
 * small pretend page from fake-dom.js, in the order patient.html loads them
 * (shared.js, then patient.js). The network call is replaced by a stand-in,
 * so nothing is sent. Only fake patients are used.
 *
 * Run from the repo folder:   npm test
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { makeDocument, click, pressKey, dispatch } = require("./fake-dom");

const ROOT = path.join(__dirname, "..", "..");

/** A pretend sessionStorage (the browser's storage for one tab). */
function fakeSessionStorage(initial) {
  const items = new Map(Object.entries(initial || {}));
  return {
    items,
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

/**
 * Loads scripts into a sandbox with a fresh pretend page. options:
 *   search    the page address's ?... part, for example "?id=p1"
 *   storage   a fakeSessionStorage, or none (storage switched off)
 * setTimeout is a list the test can run on demand (timers.flush()).
 */
function loadScripts(files, options) {
  const opts = options || {};
  const document = makeDocument();
  const timers = {
    pending: [],
    flush() {
      const due = this.pending;
      this.pending = [];
      due.forEach((callback) => callback());
    },
  };
  const context = {
    window: { location: { search: opts.search || "" } },
    document,
    Option: document.Option,
    URLSearchParams,
    atob,
    setTimeout: (callback) => {
      timers.pending.push(callback);
      return timers.pending.length;
    },
    clearTimeout: () => {},
  };
  if (opts.storage) context.sessionStorage = opts.storage;
  const sandbox = vm.createContext(context);
  if (opts.beforeLoad) opts.beforeLoad(sandbox);
  files.forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), sandbox, { filename: file });
  });
  return { page: sandbox, document, timers };
}

/** Values made in the sandbox, as ordinary Node values (see page.test.js). */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Lets the page finish what it does after an answer (the code after "await"). */
function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

/** A Google-shaped sign-in token that runs out `secondsLeft` from now. */
function fakeToken(secondsLeft) {
  const claims = { email: "nurse@clinic.org", exp: Math.floor(Date.now() / 1000) + secondsLeft };
  return "header." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".signature";
}

/** One fake patient, as getPatient sends it. */
function fakePatient() {
  return {
    patient_id: "p1",
    full_name: "DEMO Thandi Mokoena",
    date_of_birth: "1961-04-02",
    gender: "female",
    primary_phone: "0821234567",
    alternate_phone: "",
    next_of_kin_name: "DEMO Sipho Mokoena",
    next_of_kin_phone: "0839876543",
    physical_address: "12 Demo Street, Soweto",
    nearest_clinic: "Demo Clinic",
    distance_to_clinic_km: 14.5,
    amputation_date: "2026-09-01",
    amputation_level_legacy: "transtibial",
    amputation_side: "Left",
    amputation_level: "Transtibial (below knee)",
    second_side_level: "",
    amputation_cause: "diabetes",
    assessment_date: "2026-10-01",
    fitting_date: "2026-11-04",
    consent_signed: "yes",
    consent_signed_date: "2026-09-03",
    consent_document_link: "javascript:alert(1)",
    status: "active",
    assigned_practitioner: "Dr Demo",
    created_at: "2026-09-03T08:15:00.000Z",
    updated_at: "2026-11-04T09:00:00.000Z",
    created_by: "admin@clinic.org",
    followups: [
      {
        followup_id: "f2",
        patient_id: "p1",
        scheduled_date: "2026-12-04",
        followup_type: "week_6",
      },
      {
        followup_id: "f1",
        patient_id: "p1",
        scheduled_date: "2026-09-15",
        followup_type: "week_2",
        contact_attempted_date: "2026-09-15",
        contact_successful: "yes",
        contact_method: "phone",
        socket_fit_ok: "yes",
        pain_reported: "no",
        notes_free_text: "Walking with crutches.",
      },
    ],
  };
}

// The day the patient page tests pretend it is, so the late badges and the
// banner do not change with the real date.
const TEST_TODAY = "2026-12-08";

/**
 * The patient page with a fake patient on it. Requests are recorded in
 * `sent` and wait until the test calls serverSays.ok(data) or
 * serverSays.fail(message, code). options:
 *   today     the day it is, "YYYY-MM-DD" (TEST_TODAY when left out)
 *   patient   changes to fakePatient(), for example { followups: [...] }
 */
function patientPage(options) {
  const opts = options || {};
  const loaded = loadScripts(["shared.js", "patient.js"], { search: "?id=p1" });
  const { page, document } = loaded;
  const today = opts.today || TEST_TODAY;
  page.todayInSouthAfrica = () => today;
  page.resetFollowupForm(); // the form filled in the real today when it loaded
  const sent = [];
  const waiting = [];
  page.postToServer = (body) => {
    sent.push(plain(body));
    return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  };
  page.renderPatient(Object.assign(fakePatient(), opts.patient || {}));
  page.showState("ready");
  const field = (name) => vm.runInContext("fieldContainers", page).get(name);
  return Object.assign(loaded, {
    sent,
    field,
    toast: document.getElementById("toast"),
    timeline: document.getElementById("timeline"),
    editButton: (name) => field(name).querySelector(".edit-button"),
    editorInput: (name) => field(name).querySelector(".input"),
    serverSays: {
      ok: (data) => {
        waiting.shift().resolve(Object.assign({ ok: true }, data));
        return settle();
      },
      fail: (message, code) => {
        const err = new Error("The server reported a problem: " + message);
        err.serverMessage = message;
        err.code = code;
        waiting.shift().reject(err);
        return settle();
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Showing the record
// ---------------------------------------------------------------------------

test("patient page 1. the record shows the name as heading, the status badge and every field", () => {
  const t = patientPage();
  assert.equal(t.document.getElementById("patient-name").textContent, "DEMO Thandi Mokoena");
  const badge = t.field("status").querySelector(".badge");
  assert.equal(badge.textContent, "Active");
  assert.equal(badge.getAttribute("aria-label"), "Status: Active");
  assert.ok(badge.classList.contains("badge-active"));
  // All 27 Patients tab columns have a place on the page.
  assert.equal(vm.runInContext("fieldContainers", t.page).size, 27);
  // The phone opens the dialler and keeps its leading 0.
  const phone = t.field("primary_phone").querySelector("a");
  assert.equal(phone.href, "tel:0821234567");
  assert.equal(phone.textContent, "0821234567");
  // Days read as words, blanks say so, the distance has its unit.
  assert.match(t.field("date_of_birth").textContent, /2 Apr 1961/);
  assert.match(t.field("alternate_phone").textContent, /Not recorded/);
  assert.match(t.field("distance_to_clinic_km").textContent, /14\.5 km/);
  assert.match(t.field("amputation_level").textContent, /Transtibial \(below knee\)/);
  // The record's own dates have no Edit button; the others do.
  assert.equal(t.editButton("created_at"), null);
  assert.equal(t.editButton("patient_id"), null);
  assert.equal(t.editButton("date_of_birth").getAttribute("aria-label"), "Edit date of birth");
});

test("patient page 2. a consent link that is not https:// is shown as text, never a link", () => {
  const t = patientPage();
  const box = t.field("consent_document_link");
  assert.equal(box.querySelector("a"), null);
  assert.match(box.textContent, /javascript:alert\(1\)/);
});

test("patient page 3. the history is an ordered list, newest first, with a badge for each", () => {
  const t = patientPage();
  // The pretend page makes plain boxes, so read the real tag from patient.html.
  const html = fs.readFileSync(path.join(ROOT, "patient.html"), "utf8");
  assert.match(html, /<ol class="timeline" id="timeline">/);
  const items = t.timeline.children;
  assert.equal(items.length, 2);
  assert.match(items[0].textContent, /4 Dec 2026/);
  assert.match(items[0].textContent, /Planned\. No contact logged yet\./);
  assert.equal(
    items[0].querySelector(".badge").getAttribute("aria-label"),
    "Contact status: Planned"
  );
  assert.match(items[1].textContent, /Reached/);
  assert.match(items[1].textContent, /Walking with crutches\./);
  assert.match(items[1].textContent, /Device in use\s*Not recorded/);
});

test("patient page 4. no id in the address shows a clear message and sends nothing", async () => {
  const { page, document } = loadScripts(["shared.js", "patient.js"], { search: "" });
  const sent = [];
  page.postToServer = (body) => sent.push(body);
  await page.loadPatient();
  assert.equal(sent.length, 0);
  assert.match(document.getElementById("error-message").textContent, /No patient was chosen/);
  assert.equal(document.getElementById("error-state").hidden, false);
});

// ---------------------------------------------------------------------------
// Editing a field
// ---------------------------------------------------------------------------

test("patient page 5. Edit opens a dd/mm/yyyy box with focus; a bad date is caught before sending", () => {
  const t = patientPage();
  click(t.editButton("date_of_birth"));
  const input = t.editorInput("date_of_birth");
  assert.equal(input.value, "02/04/1961");
  assert.equal(t.document.activeElement, input);
  assert.ok(t.field("date_of_birth").querySelector(".date-pick-button"));
  input.value = "31/02/1961";
  pressKey(t.document, "Enter");
  assert.equal(t.sent.length, 0);
  const error = t.field("date_of_birth").querySelector(".field-error");
  assert.equal(error.hidden, false);
  assert.match(error.textContent, /dd\/mm\/yyyy/);
  assert.equal(input.getAttribute("aria-invalid"), "true");
});

test("patient page 6. Enter saves one field as YYYY-MM-DD, then the new value shows", async () => {
  const t = patientPage();
  click(t.editButton("date_of_birth"));
  t.editorInput("date_of_birth").value = "3/4/1961";
  pressKey(t.document, "Enter");
  assert.deepEqual(t.sent, [
    { action: "updatePatient", patient_id: "p1", changes: { date_of_birth: "1961-04-03" } },
  ]);
  // While saving: Save and Cancel are disabled, Save shows the spinner.
  const save = t.field("date_of_birth").querySelector(".editor-save");
  assert.equal(save.disabled, true);
  assert.ok(save.classList.contains("is-busy"));
  // A second Enter does not send twice.
  pressKey(t.document, "Enter");
  assert.equal(t.sent.length, 1);

  const updated = Object.assign(fakePatient(), {
    date_of_birth: "1961-04-03",
    updated_at: "2026-12-18T08:00:00.000Z",
  });
  delete updated.followups;
  await t.serverSays.ok({ changed_fields: ["date_of_birth"], patient: updated });
  assert.match(t.field("date_of_birth").textContent, /3 Apr 1961/);
  assert.equal(t.field("date_of_birth").querySelector(".field-editor"), null);
  assert.equal(t.document.activeElement, t.editButton("date_of_birth"));
  assert.equal(t.toast.textContent, "Saved: Date of birth.");
  // The history is kept after the save.
  assert.equal(t.timeline.children.length, 2);
});

test("patient page 7. Escape and Cancel close the box, send nothing and return focus", () => {
  const t = patientPage();
  click(t.editButton("nearest_clinic"));
  t.editorInput("nearest_clinic").value = "Somewhere else";
  pressKey(t.document, "Escape");
  assert.equal(t.sent.length, 0);
  assert.match(t.field("nearest_clinic").textContent, /Demo Clinic/);
  assert.equal(t.document.activeElement, t.editButton("nearest_clinic"));

  click(t.editButton("nearest_clinic"));
  click(t.field("nearest_clinic").querySelector(".editor-cancel"));
  assert.equal(t.sent.length, 0);
  assert.equal(t.field("nearest_clinic").querySelector(".field-editor"), null);
});

test("patient page 8. a refused save keeps the box open with the server's reason", async () => {
  const t = patientPage();
  click(t.editButton("nearest_clinic"));
  t.editorInput("nearest_clinic").value = "New Clinic";
  click(t.field("nearest_clinic").querySelector(".editor-save"));
  await t.serverSays.fail("Google Sheets refused the update.");
  const error = t.field("nearest_clinic").querySelector(".field-error");
  assert.equal(error.textContent, "Google Sheets refused the update.");
  assert.equal(t.editorInput("nearest_clinic").value, "New Clinic");
  assert.equal(t.field("nearest_clinic").querySelector(".editor-save").disabled, false);
  assert.match(t.toast.textContent, /^Not saved/);
});

test("patient page 9. status is a dropdown with no blank; the badge updates after saving", async () => {
  const t = patientPage();
  click(t.editButton("status"));
  const select = t.editorInput("status");
  assert.equal(select.tagName, "SELECT");
  assert.deepEqual(
    select.children.map((o) => o.value),
    ["active", "inactive", "lost_to_follow_up", "deceased"]
  );
  select.value = "lost_to_follow_up";
  click(t.field("status").querySelector(".editor-save"));
  assert.deepEqual(t.sent[0].changes, { status: "lost_to_follow_up" });
  const updated = Object.assign(fakePatient(), { status: "lost_to_follow_up" });
  await t.serverSays.ok({ changed_fields: ["status"], patient: updated });
  const badge = t.field("status").querySelector(".badge");
  assert.equal(badge.getAttribute("aria-label"), "Status: Lost to follow-up");
  // Optional dropdowns do offer a blank "Not recorded".
  click(t.editButton("gender"));
  assert.equal(t.editorInput("gender").children[0].textContent, "Not recorded");
});

test("patient page 10. phones are sent as text with the 0; a short number is refused", () => {
  const t = patientPage();
  click(t.editButton("next_of_kin_phone"));
  const input = t.editorInput("next_of_kin_phone");
  assert.equal(input.type, "tel");
  input.value = "0712";
  pressKey(t.document, "Enter");
  assert.equal(t.sent.length, 0);
  input.value = "071 222 3333";
  pressKey(t.document, "Enter");
  assert.deepEqual(t.sent[0].changes, { next_of_kin_phone: "071 222 3333" });
});

test("patient page 11. the name cannot be emptied, and editing it keeps the heading", () => {
  const t = patientPage();
  click(t.editButton("full_name"));
  assert.equal(t.document.getElementById("patient-name").textContent, "DEMO Thandi Mokoena");
  t.editorInput("full_name").value = "   ";
  pressKey(t.document, "Enter");
  assert.equal(t.sent.length, 0);
  assert.match(t.field("full_name").querySelector(".field-error").textContent, /cannot be left/);
});

test("patient page 12. only one field is edited at a time", () => {
  const t = patientPage();
  click(t.editButton("gender"));
  click(t.editButton("nearest_clinic"));
  assert.equal(t.field("gender").querySelector(".field-editor"), null);
  assert.ok(t.field("nearest_clinic").querySelector(".field-editor"));
});

// ---------------------------------------------------------------------------
// Adding a follow-up
// ---------------------------------------------------------------------------

/** The add follow-up form's parts. */
function form(t) {
  const get = (id) => t.document.getElementById(id);
  return {
    date: get("new-scheduled-date-slot").querySelector(".date-text"),
    type: get("new-followup-type"),
    result: get("new-contact-successful"),
    method: get("new-contact-method"),
    notes: get("new-notes"),
    button: get("add-followup-button"),
    error: get("followup-form-error"),
    submit: () => dispatch(get("followup-form"), "submit"),
  };
}

test("patient page 13. the form starts on today and refuses a missing type", () => {
  const t = patientPage();
  const f = form(t);
  const today = t.page.todayInSouthAfrica().split("-").reverse().join("/");
  assert.equal(f.date.value, today);
  assert.equal(f.type.children[0].textContent, "Choose a type");
  const event = f.submit();
  assert.equal(event.defaultPrevented, true);
  assert.equal(t.sent.length, 0);
  assert.equal(f.error.textContent, "Choose the follow-up type.");
});

test("patient page 14. a logged contact is sent with today's date and only once", async () => {
  const t = patientPage();
  const f = form(t);
  f.date.value = "20/12/2026";
  f.type.value = "month_3";
  f.result.value = "partial";
  dispatch(f.result, "change");
  assert.equal(f.method.value, "phone");
  f.notes.value = "  Will call back.  ";
  f.submit();
  f.submit(); // a second press while saving does nothing
  assert.equal(t.sent.length, 1);
  assert.deepEqual(t.sent[0], {
    action: "addFollowup",
    followup: {
      patient_id: "p1",
      scheduled_date: "2026-12-20",
      followup_type: "month_3",
      contact_method: "phone",
      contact_successful: "partial",
      contact_attempted_date: t.page.todayInSouthAfrica(),
      notes_free_text: "Will call back.",
    },
  });
  assert.equal(f.button.disabled, true);

  await t.serverSays.ok({ followup_id: "f-new", contact_logged: true });
  const first = t.timeline.children[0];
  assert.ok(first.classList.contains("is-new"));
  assert.match(first.textContent, /20 Dec 2026/);
  assert.match(first.textContent, /Partly reached/);
  assert.equal(f.type.value, "");
  assert.equal(f.notes.value, "");
  assert.equal(f.button.disabled, false);
  assert.equal(t.toast.textContent, "Saved: the contact was logged.");
});

test("patient page 15. a failed follow-up keeps what was typed and says why", async () => {
  const t = patientPage();
  const f = form(t);
  f.type.value = "week_2";
  f.submit();
  assert.equal(t.sent[0].followup.contact_successful, undefined);
  await t.serverSays.fail("Could not reach the server.");
  assert.equal(f.type.value, "week_2");
  assert.equal(f.error.textContent, "Not saved: Could not reach the server.");
  assert.equal(t.timeline.children.length, 2);
  assert.equal(f.button.disabled, false);
});

// ---------------------------------------------------------------------------
// The dashboard's name links, and the kept sign-in
// ---------------------------------------------------------------------------

test("patient page 16. dashboard names link to the record; the link waits while a call saves", () => {
  const { page, document } = loadScripts(["shared.js", "app.js"]);
  page.postToServer = () => new Promise(() => {});
  page.refreshInBackground = () => {};
  document.getElementById("search-input").value = "";
  document.getElementById("practitioner-filter").value = "";
  page.renderContactTable(
    page.contactTableRows({
      overdue_patients: [
        {
          patient_id: "a b/1",
          full_name: "DEMO Ayanda Mthembu",
          primary_phone: "0820000000",
          followup_type: "week_2",
          scheduled_date: "2026-12-01",
          days_overdue: 17,
          tier: "overdue",
        },
      ],
    })
  );
  const row = document.getElementById("overdue-rows").children[0];
  const link = row.querySelector(".patient-link");
  assert.equal(link.href, "patient.html?id=a%20b%2F1");
  assert.equal(link.textContent, "DEMO Ayanda Mthembu");
  // A normal click is left alone, so the browser opens the record.
  assert.equal(click(link).defaultPrevented, false);
  // While a call is saving, the click is held back with a message.
  click(row.querySelector(".log-call-button"));
  click(row.querySelector(".call-answer"));
  assert.equal(click(link).defaultPrevented, true);
  assert.match(document.getElementById("toast").textContent, /still saving/);
});

test("patient page 17. a kept sign-in is reused until it is about to run out", () => {
  const key = "amputee-rehab-tracker.id_token";
  let loads = 0;
  const countLoads = (sandbox) => {
    sandbox.__count = () => loads++;
  };
  const hookLoad = (page) => {
    page.startPage({ viewId: "x", load: () => loads++, clear: () => {} });
  };

  const fresh = fakeSessionStorage({ [key]: fakeToken(1800) });
  const a = loadScripts(["shared.js"], { storage: fresh, beforeLoad: countLoads });
  hookLoad(a.page);
  assert.equal(loads, 1, "a fresh token loads the page straight away");
  assert.equal(vm.runInContext("idToken", a.page), fresh.getItem(key));

  const old = fakeSessionStorage({ [key]: fakeToken(60) });
  const b = loadScripts(["shared.js"], { storage: old });
  hookLoad(b.page);
  assert.equal(loads, 1, "a token with a minute left is not used");
  assert.equal(old.getItem(key), null);
  assert.equal(b.document.getElementById("signed-out-state").hidden, false);
});

test("patient page 18. signing in keeps the token for this tab; Sign out removes it", () => {
  const key = "amputee-rehab-tracker.id_token";
  const storage = fakeSessionStorage();
  const { page, document } = loadScripts(["shared.js"], { storage });
  page.startPage({ viewId: "x", load: () => {}, clear: () => {} });
  const token = fakeToken(3600);
  page.handleSignIn({ credential: token });
  assert.equal(storage.getItem(key), token);
  click(document.getElementById("sign-out-button"));
  assert.equal(storage.getItem(key), null);
  assert.equal(vm.runInContext("idToken", page), null);
  assert.equal(document.getElementById("sign-in-message").textContent, "You have signed out.");
});

test("patient page 19. timestamps read like the dates, in South African time", () => {
  const { page } = loadScripts(["shared.js"]);
  assert.equal(page.formatTimestamp(new Date("2026-12-04T07:05:00Z")), "4 Dec 2026, 09:05");
  assert.equal(page.formatTimestamp(new Date("2026-12-31T22:30:00Z")), "1 Jan 2027, 00:30");
});

// ---------------------------------------------------------------------------
// Session 11.5: late badges, the upcoming banner, the duplicate check
// ---------------------------------------------------------------------------

/** A follow-up for the fake patient. contact adds a logged call. */
function followup(id, scheduled, type, contact) {
  const row = { followup_id: id, patient_id: "p1", scheduled_date: scheduled, followup_type: type };
  if (contact) {
    row.contact_attempted_date = contact.date;
    row.contact_successful = contact.result;
    row.contact_method = "phone";
  }
  return row;
}

/** The history item for one follow-up, found by its date and type text. */
function itemFor(t, dateText, typeText) {
  return t.timeline.children.find(
    (item) => item.textContent.includes(dateText) && item.textContent.includes(typeText)
  );
}

/** A history item's badge text. */
function badgeOf(item) {
  return item.querySelector(".badge").textContent;
}

test("patient page 20. a follow-up with no call shows Planned, Overdue or Critical by days late", () => {
  const t = patientPage({
    today: "2026-12-30",
    patient: {
      followups: [
        followup("a", "2027-01-05", "month_3"), // not due yet
        followup("b", "2026-12-23", "ad_hoc"), // 7 days late: still Planned
        followup("c", "2026-12-22", "week_6"), // 8 days late: Overdue
        followup("d", "2026-12-09", "week_2"), // 21 days late: still Overdue
        followup("e", "2026-12-08", "month_6"), // 22 days late: Critical
      ],
    },
  });
  assert.equal(badgeOf(itemFor(t, "5 Jan 2027", "Month 3")), "Planned");
  assert.equal(badgeOf(itemFor(t, "23 Dec 2026", "Ad hoc")), "Planned");
  assert.match(
    itemFor(t, "23 Dec 2026", "Ad hoc").textContent,
    /Planned\. No contact logged yet\./
  );

  const overdue = itemFor(t, "22 Dec 2026", "Week 6");
  assert.equal(badgeOf(overdue), "Overdue");
  assert.ok(overdue.querySelector(".badge").classList.contains("badge-overdue"));
  assert.match(overdue.textContent, /No contact logged yet\. 8 days late\./);
  assert.equal(overdue.querySelector(".info-tip"), null);
  assert.equal(badgeOf(itemFor(t, "9 Dec 2026", "Week 2")), "Overdue");

  const critical = itemFor(t, "8 Dec 2026", "Month 6");
  assert.equal(badgeOf(critical), "Critical");
  assert.equal(
    critical.querySelector(".badge").getAttribute("aria-label"),
    "Contact status: Critical"
  );
  assert.match(critical.textContent, /22 days late\./);
  // The same "i" as the dashboard, with the new wording.
  const tip = critical.querySelector(".info-tip-text");
  assert.match(tip.textContent, /^More than 21 days past this scheduled check-in, with no /);
  assert.equal(tip.textContent, vm.runInContext("CRITICAL_EXPLANATION", t.page));
});

test("patient page 21. a reached check-in shows Done; No answer and Partly rows keep their own badge", () => {
  const t = patientPage({
    today: "2026-12-30",
    patient: {
      followups: [
        // Planned row, and a second row for the same check-in that reached them.
        followup("a", "2026-12-04", "week_6"),
        followup("b", "2026-12-04", "week_6", { date: "2026-12-05", result: "yes" }),
        // Planned row whose check-in only got a "No answer": still late.
        followup("c", "2026-12-01", "month_3"),
        followup("d", "2026-12-01", "month_3", { date: "2026-12-02", result: "no" }),
        followup("e", "2026-11-20", "week_2", { date: "2026-11-21", result: "partial" }),
      ],
    },
  });
  const items = t.timeline.children;
  const sameDay = items.filter((i) => i.textContent.includes("4 Dec 2026"));
  assert.deepEqual(sameDay.map(badgeOf).sort(), ["Done", "Reached"]);
  const planned = sameDay.find((i) => badgeOf(i) === "Done");
  assert.equal(badgeOf(planned), "Done");
  assert.match(planned.textContent, /The patient was reached for this check-in\./);

  const late = items.filter((i) => i.textContent.includes("1 Dec 2026"));
  assert.deepEqual(late.map(badgeOf).sort(), ["Critical", "No answer"]);
  assert.equal(badgeOf(itemFor(t, "20 Nov 2026", "Week 2")), "Partly reached");
});

test("patient page 22. the amber banner shows for an active patient with nothing ahead", () => {
  const banner = (t) => t.document.getElementById("no-upcoming-banner");
  const past = [followup("a", "2026-12-01", "week_6")];

  // Only past follow-ups: shown. (The default fake patient's are both past too.)
  assert.equal(banner(patientPage({ patient: { followups: past } })).hidden, false);
  assert.equal(banner(patientPage()).hidden, false);

  // A follow-up today, or later, with no successful contact: hidden.
  const today = patientPage({ patient: { followups: [followup("b", TEST_TODAY, "ad_hoc")] } });
  assert.equal(banner(today).hidden, true);
  const ahead = [followup("c", "2027-01-10", "month_3", { date: "2026-12-08", result: "no" })];
  assert.equal(banner(patientPage({ patient: { followups: ahead } })).hidden, true);

  // A future row that already reached them does not count.
  const reached = [followup("d", "2027-01-10", "month_3", { date: "2026-12-08", result: "yes" })];
  assert.equal(banner(patientPage({ patient: { followups: reached } })).hidden, false);

  // Not shown for a patient who is not active.
  const inactive = patientPage({ patient: { status: "inactive", followups: past } });
  assert.equal(banner(inactive).hidden, true);

  // It has no close button: it stays until the condition changes.
  const html = fs.readFileSync(path.join(ROOT, "patient.html"), "utf8");
  const block = html.slice(
    html.indexOf('id="no-upcoming-banner"'),
    html.indexOf("</div>", html.indexOf('id="no-upcoming-banner"'))
  );
  assert.match(block, /No upcoming follow-ups scheduled\./);
  assert.doesNotMatch(block, /<button/);
});

test("patient page 23. planning a follow-up ahead hides the banner straight away", async () => {
  const t = patientPage();
  const banner = t.document.getElementById("no-upcoming-banner");
  assert.equal(banner.hidden, false);
  const f = form(t);
  f.date.value = "10/01/2027";
  f.type.value = "month_3";
  f.submit();
  await t.serverSays.ok({ followup_id: "f-new", contact_logged: false });
  assert.equal(banner.hidden, true);
});

test("patient page 24. a planned follow-up of the same type within 7 days asks first", async () => {
  const t = patientPage({
    patient: { followups: [followup("m3", "2026-12-27", "month_3")] },
  });
  const f = form(t);
  const prompt = t.document.getElementById("duplicate-prompt");
  f.date.value = "02/01/2027"; // 6 days after the planned one
  f.type.value = "month_3";
  f.submit();
  assert.equal(t.sent.length, 0, "nothing is sent until they choose");
  assert.equal(prompt.hidden, false);
  assert.equal(
    t.document.getElementById("duplicate-prompt-text").textContent,
    "There's already a Planned Month 3 on 27 Dec 2026. Log this call against that existing " +
      "follow-up, or add a new one?"
  );

  // Add as new: the old behaviour, one addFollowup.
  click(t.document.getElementById("add-as-new-button"));
  assert.equal(t.sent.length, 1);
  assert.equal(t.sent[0].action, "addFollowup");
  assert.equal(t.sent[0].followup.scheduled_date, "2027-01-02");
  await t.serverSays.ok({ followup_id: "f-new", contact_logged: false });
  assert.equal(prompt.hidden, true);
  assert.equal(t.timeline.children.length, 2);
  assert.equal(t.toast.textContent, "Saved: the follow-up is planned.");
});

test("patient page 25. Log against existing sends the call for that follow-up and updates it", async () => {
  const t = patientPage({
    patient: { followups: [followup("m3", "2026-12-27", "month_3")] },
  });
  const f = form(t);
  f.date.value = "08/12/2026"; // TEST_TODAY, 19 days before: outside the window
  f.type.value = "month_3";
  f.submit();
  assert.equal(t.sent.length, 1, "more than 7 days apart: no question, saved as new");
  await t.serverSays.ok({ followup_id: "f-other", contact_logged: false });

  f.date.value = "24/12/2026";
  f.type.value = "month_3";
  f.submit();
  const prompt = t.document.getElementById("duplicate-prompt");
  assert.equal(prompt.hidden, false);
  // Logging needs a result.
  click(t.document.getElementById("log-against-button"));
  assert.equal(t.sent.length, 1);
  assert.equal(
    f.error.textContent,
    "Choose how the contact went to log it against the existing follow-up."
  );

  f.result.value = "yes";
  dispatch(f.result, "change");
  f.notes.value = "Liner fits.";
  click(t.document.getElementById("log-against-button"));
  click(t.document.getElementById("log-against-button")); // a second press does nothing
  assert.equal(t.sent.length, 2);
  assert.deepEqual(t.sent[1], {
    action: "logAgainstFollowup",
    followup_id: "m3",
    contact: {
      contact_successful: "yes",
      contact_attempted_date: TEST_TODAY,
      contact_method: "phone",
      notes_free_text: "Liner fits.",
    },
  });
  assert.equal(t.document.getElementById("add-followup-button").disabled, true);

  await t.serverSays.ok({
    mode: "updated",
    followup_id: "m3",
    contact_logged: true,
    followup: Object.assign(followup("m3", "2026-12-27", "month_3"), {
      contact_attempted_date: TEST_TODAY,
      contact_successful: "yes",
      contact_method: "phone",
      notes_free_text: "Liner fits.",
    }),
  });
  // Still one row for that check-in, now Reached.
  const rows = t.timeline.children.filter((i) => i.textContent.includes("27 Dec 2026"));
  assert.equal(rows.length, 1);
  assert.equal(badgeOf(rows[0]), "Reached");
  assert.ok(rows[0].classList.contains("is-new"));
  assert.equal(prompt.hidden, true);
  assert.equal(
    t.toast.textContent,
    "Saved: the call was logged against the Month 3 on 27 Dec 2026."
  );
});

test("patient page 26. no question for another type, a logged row, or a reached check-in", () => {
  const t = patientPage({
    patient: {
      followups: [
        followup("w6", "2026-12-10", "week_6", { date: "2026-12-10", result: "no" }),
        followup("m3", "2026-12-12", "month_3"),
        followup("m3-yes", "2026-12-12", "month_3", { date: "2026-12-12", result: "yes" }),
      ],
    },
  });
  const f = form(t);
  const prompt = t.document.getElementById("duplicate-prompt");
  for (const type of ["week_2", "week_6", "month_3"]) {
    f.date.value = "11/12/2026";
    f.type.value = type;
    f.submit();
    assert.equal(prompt.hidden, true, type);
  }
  assert.equal(t.sent.length, 1, "the first press saved; the rest wait for it");
});

test("patient page 27. the question closes when the date or type changes", () => {
  const t = patientPage({ patient: { followups: [followup("m3", "2026-12-10", "month_3")] } });
  const f = form(t);
  const prompt = t.document.getElementById("duplicate-prompt");
  f.type.value = "month_3";
  f.submit();
  assert.equal(prompt.hidden, false);
  f.type.value = "month_6";
  dispatch(f.type, "change");
  assert.equal(prompt.hidden, true);
  f.type.value = "month_3";
  f.submit();
  assert.equal(prompt.hidden, false);
  dispatch(f.date, "input");
  assert.equal(prompt.hidden, true);
});

test("patient page 28. Log against existing on a row that got a call meanwhile adds a row", async () => {
  const t = patientPage({ patient: { followups: [followup("m3", "2026-12-10", "month_3")] } });
  const f = form(t);
  f.type.value = "month_3";
  f.result.value = "partial";
  f.submit();
  click(t.document.getElementById("log-against-button"));
  await t.serverSays.ok({ mode: "added", followup_id: "f-added", contact_logged: true });
  const rows = t.timeline.children.filter((i) => i.textContent.includes("10 Dec 2026"));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map(badgeOf).sort(), ["Partly reached", "Planned"]);
});

test("patient page 29. refused accounts are told who can add them; Last updated in the header", async () => {
  const t = patientPage();
  assert.match(t.document.getElementById("last-updated").textContent, /^Last updated: /);

  const { page, document } = loadScripts(["shared.js", "patient.js"], { search: "?id=p1" });
  page.postToServer = () => {
    const err = new Error("The Google account x@example.com cannot use this tracker.");
    err.code = "not_allowed";
    err.email = "x@example.com";
    return Promise.reject(err);
  };
  await page.loadPatient();
  const hint = document.getElementById("error-hint");
  assert.equal(hint.hidden, false);
  assert.equal(
    hint.textContent,
    "If you're a clinic staff member, ask your clinic admin to add your Google account to the " +
      "Staff tab."
  );
  assert.match(document.getElementById("error-message").textContent, /x@example\.com/);

  // Another kind of error has no such line.
  page.postToServer = () => Promise.reject(new Error("Could not reach the server."));
  await page.loadPatient();
  assert.equal(hint.hidden, true);
  for (const file of ["index.html", "patient.html"]) {
    const html = fs.readFileSync(path.join(ROOT, file), "utf8");
    assert.match(html, /id="error-hint"/, file);
  }
});

// ---------------------------------------------------------------------------
// Clinical observations on the Add a follow-up form
// ---------------------------------------------------------------------------

// The five clinical observation columns, in the order the dropdowns show.
const CLINICAL_ORDER = [
  "socket_fit_ok",
  "device_in_use",
  "pain_reported",
  "skin_damage_reported",
  "action_needed",
];

/** A clinical observations group's five dropdowns, by column name. */
function clinicalSelects(container) {
  const selects = container.querySelector(".clinical-section").querySelectorAll("select");
  return Object.fromEntries(CLINICAL_ORDER.map((field, i) => [field, selects[i]]));
}

/** Picks a value in a dropdown the way a person does: the value, then a change event. */
function choose(select, value) {
  select.value = value;
  dispatch(select, "change");
}

test("patient page 30. the clinical observations stay hidden until Reached or Partly reached", () => {
  const t = patientPage();
  const f = form(t);
  const section = t.document.getElementById("new-clinical-slot").querySelector(".clinical-section");
  assert.equal(section.tagName, "FIELDSET", "one group a screen reader announces");
  assert.equal(section.querySelector("legend").textContent, "Clinical observations (optional)");
  assert.equal(section.hidden, true, "hidden while nobody has been contacted");

  for (const [result, hidden] of [
    ["yes", false],
    ["no", true],
    ["partial", false],
    ["", true],
  ]) {
    choose(f.result, result);
    assert.equal(section.hidden, hidden, "result " + (result || "blank"));
  }

  // Five labelled dropdowns, each starting on its "nothing observed" choice.
  const labels = section.querySelectorAll("label");
  assert.deepEqual(
    labels.map((l) => l.textContent),
    ["Socket fit OK", "Device in use", "Pain reported", "Skin damage", "Action needed"]
  );
  const selects = section.querySelectorAll("select");
  labels.forEach((label, i) => assert.equal(label.htmlFor, selects[i].id, "label finds its box"));
  assert.deepEqual(
    selects.map((s) => [s.children[0].textContent, s.children[0].value]),
    [
      ["Not observed", ""],
      ["Not observed", ""],
      ["Not observed", ""],
      ["Not observed", ""],
      ["No action chosen", ""],
    ]
  );
  assert.deepEqual(
    selects[0].children.slice(1).map((o) => [o.value, o.textContent]),
    [
      ["yes", "Yes"],
      ["no", "No"],
      ["unknown", "Unknown"],
    ]
  );
  // The values are exactly the ones the server and the Sheet accept.
  assert.deepEqual(
    selects[4].children.slice(1).map((o) => [o.value, o.textContent]),
    [
      ["none", "None"],
      ["book_fitting_adjustment", "Book fitting adjustment"],
      ["book_repair", "Book repair"],
      ["home_visit", "Home visit"],
      ["escalate_clinical", "Escalate clinical"],
    ]
  );
});

test("patient page 31. changing Reached to No answer hides and clears the observations", () => {
  const t = patientPage();
  const f = form(t);
  choose(f.result, "yes");
  const selects = clinicalSelects(t.document.getElementById("new-clinical-slot"));
  choose(selects.socket_fit_ok, "no");
  choose(selects.action_needed, "book_fitting_adjustment");

  choose(f.result, "no");
  CLINICAL_ORDER.forEach((field) => assert.equal(selects[field].value, "", field));
  // Choosing Reached again does not bring the old answers back.
  choose(f.result, "yes");
  CLINICAL_ORDER.forEach((field) => assert.equal(selects[field].value, "", field));

  choose(selects.pain_reported, "yes");
  choose(f.result, "no");
  f.type.value = "month_6"; // no planned Month 6 nearby, so no duplicate question
  f.submit();
  assert.equal(t.sent.length, 1);
  CLINICAL_ORDER.forEach((field) => assert.equal(t.sent[0].followup[field], undefined, field));
});

test("patient page 32. only the observations chosen are sent, never Not observed", async () => {
  const t = patientPage();
  const f = form(t);
  f.date.value = "08/12/2026";
  f.type.value = "ad_hoc";
  choose(f.result, "yes");
  const selects = clinicalSelects(t.document.getElementById("new-clinical-slot"));
  choose(selects.socket_fit_ok, "no");
  choose(selects.skin_damage_reported, "unknown");
  choose(selects.action_needed, "book_fitting_adjustment");
  f.submit();

  assert.deepEqual(t.sent[0], {
    action: "addFollowup",
    followup: {
      patient_id: "p1",
      scheduled_date: "2026-12-08",
      followup_type: "ad_hoc",
      contact_method: "phone",
      contact_successful: "yes",
      contact_attempted_date: TEST_TODAY,
      socket_fit_ok: "no",
      skin_damage_reported: "unknown",
      action_needed: "book_fitting_adjustment",
    },
  });

  // Saved: the history shows the answers and the form is empty and hidden again.
  await t.serverSays.ok({ followup_id: "f-new", contact_logged: true });
  const first = t.timeline.children[0];
  assert.match(first.textContent, /Socket fit OKNo/);
  assert.match(first.textContent, /Action neededBook fitting adjustment/);
  assert.match(first.textContent, /Device in useNot recorded/);
  const section = t.document.getElementById("new-clinical-slot").querySelector(".clinical-section");
  assert.equal(section.hidden, true);
  CLINICAL_ORDER.forEach((field) => assert.equal(selects[field].value, "", field));
});

test("patient page 33. Log against existing carries the observations to the planned follow-up", () => {
  const t = patientPage({ patient: { followups: [followup("m3", "2026-12-10", "month_3")] } });
  const f = form(t);
  f.type.value = "month_3";
  choose(f.result, "partial");
  choose(clinicalSelects(t.document.getElementById("new-clinical-slot")).device_in_use, "no");
  f.submit();
  click(t.document.getElementById("log-against-button"));
  assert.deepEqual(t.sent[0], {
    action: "logAgainstFollowup",
    followup_id: "m3",
    contact: {
      contact_successful: "partial",
      contact_attempted_date: TEST_TODAY,
      device_in_use: "no",
      contact_method: "phone",
    },
  });
});

// ---------------------------------------------------------------------------
// Editing a follow-up in the history
// ---------------------------------------------------------------------------

/** The Edit button of the history item for one date and type. */
function editButtonFor(t, dateText, typeText) {
  return itemFor(t, dateText, typeText).querySelector(".followup-edit-button");
}

/** The open edit panel's parts. */
function editorParts(t) {
  const panel = t.timeline.querySelector(".followup-editor");
  const selects = panel.querySelectorAll("select");
  return {
    panel,
    result: selects[0],
    method: selects[1],
    clinical: clinicalSelects(panel),
    section: panel.querySelector(".clinical-section"),
    notes: panel.querySelector("textarea"),
    save: panel.querySelectorAll("button").find((b) => b.textContent === "Save"),
    cancel: panel.querySelectorAll("button").find((b) => b.textContent === "Cancel"),
    error: panel.querySelector(".field-error"),
  };
}

test("patient page 34. each follow-up has an Edit button that opens a filled-in panel", () => {
  const t = patientPage();
  const items = t.timeline.children;
  assert.equal(items.length, 2);
  items.forEach((item) => assert.ok(item.querySelector(".followup-edit-button"), "every item"));
  const button = editButtonFor(t, "15 Sep 2026", "Week 2");
  assert.equal(button.getAttribute("aria-label"), "Edit follow-up, Week 2 on 15 Sep 2026");

  click(button);
  const e = editorParts(t);
  assert.equal(button.hidden, true, "the button makes way for the panel");
  assert.equal(e.panel.getAttribute("aria-label"), "Edit follow-up, Week 2 on 15 Sep 2026");
  assert.equal(e.result.value, "yes");
  assert.equal(e.method.value, "phone");
  assert.equal(e.notes.value, "Walking with crutches.");
  assert.equal(e.section.hidden, false, "Reached: the observations show");
  assert.equal(e.clinical.socket_fit_ok.value, "yes");
  assert.equal(e.clinical.pain_reported.value, "no");
  assert.equal(e.clinical.device_in_use.value, "");
  assert.equal(t.document.activeElement, e.result);

  // Only one panel at a time.
  click(editButtonFor(t, "4 Dec 2026", "Week 6"));
  assert.equal(t.timeline.querySelectorAll(".followup-editor").length, 1);
  assert.equal(button.hidden, false);
});

test("patient page 35. Save sends only what changed through updateFollowup, then shows it", async () => {
  const t = patientPage();
  click(editButtonFor(t, "15 Sep 2026", "Week 2"));
  const e = editorParts(t);
  choose(e.clinical.device_in_use, "no");
  choose(e.clinical.action_needed, "book_repair");
  e.notes.value = "Walking with crutches.  "; // only spaces added: not a change
  click(e.save);
  click(e.save); // a second press while saving does nothing

  assert.equal(t.sent.length, 1);
  assert.deepEqual(t.sent[0], {
    action: "updateFollowup",
    followup_id: "f1",
    changes: { device_in_use: "no", action_needed: "book_repair" },
  });
  assert.equal(e.save.disabled, true);
  assert.equal(e.clinical.device_in_use.disabled, true);

  const saved = Object.assign(fakePatient().followups[1], {
    device_in_use: "no",
    action_needed: "book_repair",
  });
  await t.serverSays.ok({ changed_fields: ["device_in_use", "action_needed"], followup: saved });
  assert.equal(t.timeline.querySelector(".followup-editor"), null);
  const item = itemFor(t, "15 Sep 2026", "Week 2");
  assert.ok(item.classList.contains("is-new"));
  assert.match(item.textContent, /Device in useNo/);
  assert.match(item.textContent, /Action neededBook repair/);
  assert.equal(t.toast.textContent, "Saved: changes to the Week 2 on 15 Sep 2026.");
  assert.equal(t.document.activeElement, item.querySelector(".followup-edit-button"));
});

test("patient page 36. a planned follow-up: Reached adds today's date; Not contacted yet clears it", () => {
  const t = patientPage();
  click(editButtonFor(t, "4 Dec 2026", "Week 6"));
  let e = editorParts(t);
  assert.equal(e.result.value, "");
  assert.equal(e.section.hidden, true);
  choose(e.result, "yes");
  assert.equal(e.method.value, "phone");
  assert.equal(e.section.hidden, false);
  choose(e.clinical.socket_fit_ok, "yes");
  click(e.save);
  assert.deepEqual(t.sent[0].changes, {
    contact_successful: "yes",
    contact_method: "phone",
    socket_fit_ok: "yes",
    contact_attempted_date: TEST_TODAY,
  });

  // Taking a logged call back to "Not contacted yet" makes it planned again.
  const logged = followup("w6", "2026-12-04", "week_6", { date: "2026-12-05", result: "no" });
  const t2 = patientPage({ patient: { followups: [logged] } });
  click(editButtonFor(t2, "4 Dec 2026", "Week 6"));
  e = editorParts(t2);
  choose(e.result, "");
  click(e.save);
  assert.deepEqual(t2.sent[0].changes, { contact_successful: "", contact_attempted_date: "" });
});

test("patient page 37. Reached changed to No answer clears saved observations; untouched values stay", () => {
  const t = patientPage();
  click(editButtonFor(t, "15 Sep 2026", "Week 2"));
  let e = editorParts(t);
  choose(e.result, "no");
  assert.equal(e.section.hidden, true);
  click(e.save);
  // socket_fit_ok and pain_reported were saved, so they are cleared; the
  // three empty ones stay as they are.
  assert.deepEqual(t.sent[0].changes, {
    contact_successful: "no",
    socket_fit_ok: "",
    pain_reported: "",
  });

  // A No answer row with an old observation in the Sheet: editing only its
  // notes leaves the hidden observation alone.
  const old = followup("w6", "2026-12-04", "week_6", { date: "2026-12-05", result: "no" });
  old.socket_fit_ok = "yes";
  old.contact_method = "fax"; // typed into the Sheet by hand: not on the list
  const t2 = patientPage({ patient: { followups: [old] } });
  click(editButtonFor(t2, "4 Dec 2026", "Week 6"));
  e = editorParts(t2);
  assert.equal(e.method.value, "", "a value not on the list shows as blank");
  e.notes.value = "Phone off.";
  click(e.save);
  assert.deepEqual(t2.sent[0].changes, { notes_free_text: "Phone off." }, "nothing else cleared");
});

test("patient page 38. Cancel, Escape and no change send nothing; a refused save keeps the panel", async () => {
  const t = patientPage();
  const button = editButtonFor(t, "15 Sep 2026", "Week 2");
  click(button);
  click(editorParts(t).cancel);
  assert.equal(t.timeline.querySelector(".followup-editor"), null);
  assert.equal(t.document.activeElement, button);

  click(button);
  pressKey(t.document, "Escape");
  assert.equal(t.timeline.querySelector(".followup-editor"), null);
  assert.equal(t.document.activeElement, button);

  click(button);
  click(editorParts(t).save);
  assert.equal(t.sent.length, 0);
  assert.equal(t.toast.textContent, "Nothing to save: no changes were made.");
  assert.equal(t.timeline.querySelector(".followup-editor"), null);

  click(button);
  const e = editorParts(t);
  choose(e.clinical.skin_damage_reported, "yes");
  click(e.save);
  await t.serverSays.fail("Google Sheets refused the update.");
  assert.ok(e.panel.isConnected, "the panel stays open");
  assert.equal(e.error.hidden, false);
  assert.equal(e.error.textContent, "Not saved: Google Sheets refused the update.");
  assert.equal(e.clinical.skin_damage_reported.value, "yes");
  assert.equal(e.clinical.skin_damage_reported.disabled, false);
  assert.equal(e.save.disabled, false);
  assert.equal(t.document.activeElement, e.save);
});

test("patient page 39. the edit panel says who logged the contact, read only, and never sends it", async () => {
  const logged = Object.assign(
    followup("w2", "2026-12-15", "week_2", { date: "2026-12-17", result: "yes" }),
    // 22:30 UTC on 16 Dec is 00:30 on 17 Dec in South Africa.
    { completed_by: "nurse-a@clinic.org", completed_at: "2026-12-16T22:30:00.000Z" }
  );
  const t = patientPage({
    patient: { followups: [followup("m3", "2027-01-05", "month_3"), logged] },
  });

  click(editButtonFor(t, "15 Dec 2026", "Week 2"));
  let e = editorParts(t);
  const author = e.panel.querySelector(".followup-editor-author");
  assert.equal(author.tagName, "P", "plain text, not a box to type in");
  assert.equal(author.textContent, "Logged by nurse-a@clinic.org on 17 Dec 2026.");
  choose(e.clinical.socket_fit_ok, "no");
  click(e.save);
  assert.deepEqual(t.sent[0].changes, { socket_fit_ok: "no" }, "no completed_by or completed_at");
  await t.serverSays.ok({ changed_fields: ["socket_fit_ok"] });
  // The page's own copy keeps the author too.
  click(editButtonFor(t, "15 Dec 2026", "Week 2"));
  assert.equal(
    editorParts(t).panel.querySelector(".followup-editor-author").textContent,
    "Logged by nurse-a@clinic.org on 17 Dec 2026."
  );

  click(editButtonFor(t, "5 Jan 2027", "Month 3"));
  e = editorParts(t);
  assert.equal(
    e.panel.querySelector(".followup-editor-author").textContent,
    "Not logged yet. Saving how the contact went logs it under your name."
  );
  // A logged row with no completed_by (older data) still says when.
  assert.equal(
    vm.runInContext("describeLoggedBy", t.page)(fakePatient().followups[1]),
    "Logged on 15 Sep 2026. Who logged it was not recorded."
  );
});

// ---------------------------------------------------------------------------
// Email addresses are shown exactly as stored (the "Added by" @ check)
// ---------------------------------------------------------------------------

// An address with every character a real one may hold: a dot, a plus, a
// hyphen and the @. If any display step ever drops or changes one, this fails.
const TRICKY_EMAIL = "nurse.a+clinic@demo-clinic.org.za";

test("patient page 40. Added by, Logged by and Signed in as show the full email, @ included", () => {
  const logged = Object.assign(
    followup("w2", "2026-12-15", "week_2", { date: "2026-12-17", result: "yes" }),
    { completed_by: TRICKY_EMAIL, completed_at: "2026-12-17T08:00:00.000Z" }
  );
  const t = patientPage({ patient: { created_by: TRICKY_EMAIL, followups: [logged] } });

  // Added by, in the Record section: the label, then the address untouched.
  const addedBy = t.field("created_by");
  assert.equal(addedBy.querySelector(".field-label").textContent, "Added by");
  assert.equal(addedBy.querySelector(".field-value").textContent, TRICKY_EMAIL);

  // Logged by, in the follow-up Edit panel.
  click(editButtonFor(t, "15 Dec 2026", "Week 2"));
  assert.equal(
    editorParts(t).panel.querySelector(".followup-editor-author").textContent,
    "Logged by " + TRICKY_EMAIL + " on 17 Dec 2026."
  );

  // Signed in as, in the page header.
  t.page.showAccount(TRICKY_EMAIL);
  assert.equal(
    t.document.getElementById("account-email").textContent,
    "Signed in as " + TRICKY_EMAIL
  );
});

// ---------------------------------------------------------------------------
// Session 13: amputation side and level, and devices
// ---------------------------------------------------------------------------

/** A Bilateral patient: right transfemoral, left transtibial. */
const BILATERAL_PATIENT = {
  amputation_side: "Bilateral",
  amputation_level: "Transfemoral (above knee)",
  second_side_level: "Transtibial (below knee)",
};

/** One device, as getPatient sends it. */
function fakeDevice(id, status, fitted, extra) {
  return Object.assign(
    {
      device_id: id,
      patient_id: "p1",
      device_type: "Prosthetic leg",
      side: "Right",
      level: "Transfemoral (above knee)",
      construction: "Modular",
      fitted_date: fitted,
      fitted_by: "prosthetist@clinic.org",
      status,
      status_reason: status === "Active" ? "Not applicable" : "Socket no longer fits",
      status_change_date: "",
      notes: "",
      created_by: "admin@clinic.org",
      created_at: fitted + "T09:00:00.000Z",
    },
    extra || {}
  );
}

/** The patient page, with the given devices and staff list. */
function devicesPage(options) {
  const t = patientPage(options);
  vm.runInContext(
    'staffEmails = ["nurse@clinic.org", "prosthetist@clinic.org"]; signedInEmail = "nurse@clinic.org";',
    t.page
  );
  const section = vm.runInContext("devicesSection", t.page);
  return Object.assign(t, {
    section,
    cards: () => section.querySelectorAll(".device-card"),
    items: () => section.querySelectorAll(".device-item"),
    form: () => vm.runInContext("deviceForm", t.page),
    editor: () => vm.runInContext("deviceEditor", t.page),
  });
}

/** The label and value pairs inside an element, as { label: value }. */
function pairs(element) {
  const out = {};
  element.querySelectorAll(".timeline-pair").forEach((pair) => {
    out[pair.children[0].textContent] = pair.children[1].textContent;
  });
  return out;
}

test("patient page 41. Amputation and fitting shows Side and Level, and the second side level only for Bilateral", () => {
  const one = patientPage();
  assert.equal(one.field("amputation_side").hidden, false);
  assert.equal(one.field("amputation_level").hidden, false);
  assert.equal(one.field("second_side_level").hidden, true);
  assert.match(one.field("amputation_level").textContent, /^Amputation level/);
  assert.equal(
    vm.runInContext("amputationSummary", one.page).textContent,
    "Left transtibial (below knee)"
  );
  // The value from before the split is shown, read only.
  assert.match(one.field("amputation_level_legacy").textContent, /Recorded before the split/);
  assert.equal(one.field("amputation_level_legacy").querySelector(".edit-button"), null);

  const both = patientPage({ patient: BILATERAL_PATIENT });
  assert.equal(both.field("second_side_level").hidden, false);
  assert.match(both.field("amputation_level").textContent, /^Amputation level \(right side\)/);
  assert.match(both.field("second_side_level").textContent, /^Second side level \(left side\)/);
  assert.equal(
    vm.runInContext("amputationSummary", both.page).textContent,
    "Bilateral: Right transfemoral, Left transtibial"
  );

  const unknown = patientPage({
    patient: { amputation_side: "Not recorded", amputation_level: "Not recorded" },
  });
  assert.equal(vm.runInContext("amputationSummary", unknown.page).textContent, "Not recorded");
});

test("patient page 42. changing the side to Right sends only the side, then hides the cleared second side", async () => {
  const t = patientPage({ patient: BILATERAL_PATIENT });
  click(t.editButton("amputation_side"));
  const select = t.editorInput("amputation_side");
  // The side's own "Not recorded" is a choice; there is no extra blank one.
  assert.deepEqual(
    select.children.map((o) => o.value),
    ["Left", "Right", "Bilateral", "Not recorded"]
  );
  select.value = "Right";
  click(t.field("amputation_side").querySelector(".editor-save"));
  assert.deepEqual(t.sent[0], {
    action: "updatePatient",
    patient_id: "p1",
    changes: { amputation_side: "Right" },
  });
  await t.serverSays.ok({
    changed_fields: ["amputation_side", "second_side_level"],
    patient: Object.assign(fakePatient(), BILATERAL_PATIENT, {
      amputation_side: "Right",
      second_side_level: "",
    }),
  });
  assert.equal(t.field("second_side_level").hidden, true);
  assert.equal(
    vm.runInContext("amputationSummary", t.page).textContent,
    "Right transfemoral (above knee)"
  );
});

test("patient page 43. an Active device shows as a card with its details and days in service", () => {
  const t = devicesPage({
    patient: { devices: [fakeDevice("d1", "Active", "2026-11-08", { notes: "Hydraulic knee." })] },
  });
  assert.equal(t.cards().length, 1);
  const card = t.cards()[0];
  assert.equal(card.querySelector(".device-card-title").textContent, "Prosthetic leg");
  assert.equal(card.querySelector(".badge").textContent, "Active");
  assert.deepEqual(pairs(card), {
    Side: "Right",
    Level: "Transfemoral (above knee)",
    Construction: "Modular",
    Fitted: "8 Nov 2026",
    "Days in service": "30 days", // 8 Nov to the test's 8 Dec
    "Fitted by": "prosthetist@clinic.org",
  });
  assert.equal(card.querySelector(".timeline-notes").textContent, "Hydraulic knee.");
  assert.equal(card.querySelector(".device-edit-button").textContent, "Change status");
  assert.equal(card.querySelector(".device-card-strip"), null); // only for Replacement needed
  assert.equal(t.items().length, 0);

  const none = devicesPage({ patient: { devices: [] } });
  assert.equal(none.cards().length, 0);
  assert.match(none.section.textContent, /No current device recorded\./);
  assert.match(none.section.textContent, /No previous devices\./);
});

test("patient page 44. previous devices are a timeline with a badge colour for each status", () => {
  const t = devicesPage({
    patient: {
      devices: [
        fakeDevice("d5", "Active", "2026-11-01"),
        fakeDevice("d4", "Replacement needed", "2026-01-01"),
        fakeDevice("d3", "Abandoned", "2025-06-01"),
        fakeDevice("d2", "Recovered for recycling", "2025-01-01"),
        fakeDevice("d1", "Decommissioned", "2024-01-01"),
      ],
    },
  });
  const items = t.items();
  assert.equal(t.section.querySelector(".device-timeline").tagName, "OL");
  assert.deepEqual(
    items.map((item) => [
      item.querySelector(".badge").textContent,
      item.querySelector(".badge").className.replace("badge ", ""),
    ]),
    [
      ["Replacement needed", "badge-device-replacement"], // Sunshine
      ["Abandoned", "badge-device-abandoned"], // Critical Red
      ["Recovered for recycling", "badge-device-recovered"], // Deep Atlantic
      ["Decommissioned", "badge-device-decommissioned"], // muted grey
    ]
  );
  assert.equal(
    t.cards()[0].querySelector(".badge").className,
    "badge badge-device-active" // Eucalyptus
  );
  items.forEach((item) => {
    assert.equal(item.querySelector(".device-edit-button").textContent, "Edit");
  });
});

test("patient page 45. Add device opens a form with the device dropdowns, today's date and the staff list", () => {
  const t = devicesPage({ patient: { devices: [] } });
  const add = t.section.querySelector(".add-device-button");
  assert.equal(add.textContent, "Add device");
  assert.ok(add.classList.contains("button-primary"));
  click(add);
  const form = t.form();
  assert.ok(form);
  assert.equal(t.document.activeElement, form.type);
  const values = (select) => select.children.map((o) => o.value);
  assert.deepEqual(values(form.type), [
    "",
    "Prosthetic leg",
    "Prosthetic arm",
    "Walker",
    "Crutches",
    "Wheelchair",
    "Other",
  ]);
  assert.deepEqual(values(form.construction), ["Modular", "Exoskeletal", "Not recorded"]);
  assert.equal(form.construction.value, "Not recorded");
  assert.equal(form.fittedDate.input.value, "08/12/2026");
  assert.deepEqual(values(form.fittedBy), ["nurse@clinic.org", "prosthetist@clinic.org"]);
  assert.equal(form.fittedBy.value, "nurse@clinic.org");

  // Saving without a type asks for one and sends nothing.
  click(form.save);
  assert.equal(form.error.textContent, "Choose the device type.");
  assert.equal(t.sent.length, 0);
});

test("patient page 46. a prosthetic device takes its side and level from the patient's amputation", () => {
  const t = devicesPage({ patient: Object.assign({ devices: [] }, BILATERAL_PATIENT) });
  click(t.section.querySelector(".add-device-button"));
  const form = t.form();
  form.type.value = "Prosthetic leg";
  dispatch(form.type, "change");
  // Bilateral patient with different levels: a set has no single level.
  assert.equal(form.side.value, "Bilateral set");
  assert.equal(form.level.value, "");
  form.side.value = "Right";
  dispatch(form.side, "change");
  assert.equal(form.level.value, "Transfemoral (above knee)"); // amputation_level
  form.side.value = "Left";
  dispatch(form.side, "change");
  assert.equal(form.level.value, "Transtibial (below knee)"); // second_side_level
  // A walker is not for a side or a level.
  form.type.value = "Walker";
  dispatch(form.type, "change");
  assert.equal(form.side.value, "Left"); // picked by hand above, so kept
  assert.equal(form.level.value, "Not applicable");

  // A one-sided patient: the side and level fill in together.
  const one = devicesPage({ patient: { devices: [] } });
  click(one.section.querySelector(".add-device-button"));
  const oneForm = one.form();
  oneForm.type.value = "Prosthetic leg";
  dispatch(oneForm.type, "change");
  assert.equal(oneForm.side.value, "Left");
  assert.equal(oneForm.level.value, "Transtibial (below knee)");
});

test("patient page 47. Save device sends addDevice and shows the new device as the current card", async () => {
  const t = devicesPage({ patient: { devices: [] } });
  click(t.section.querySelector(".add-device-button"));
  const form = t.form();
  form.type.value = "Prosthetic leg";
  dispatch(form.type, "change");
  form.construction.value = "Modular";
  form.notes.value = "  First fitting.  ";
  click(form.save);
  assert.deepEqual(t.sent[0], {
    action: "addDevice",
    patient_id: "p1",
    device: {
      device_type: "Prosthetic leg",
      construction: "Modular",
      fitted_date: "2026-12-08",
      fitted_by: "nurse@clinic.org",
      status: "Active",
      status_reason: "Not applicable",
      side: "Left",
      level: "Transtibial (below knee)",
      notes: "First fitting.",
    },
  });
  // A second press while it is sending does nothing.
  click(form.save);
  assert.equal(t.sent.length, 1);
  await t.serverSays.ok({ device_id: "d-new" });
  assert.equal(t.cards().length, 1);
  assert.equal(t.cards()[0].dataset.deviceId, "d-new");
  assert.ok(t.cards()[0].classList.contains("is-new"));
  assert.equal(t.form(), null);
  assert.match(t.toast.textContent, /^Saved: the Prosthetic leg fitted 8 Dec 2026 was added\.$/);
});

test("patient page 48. Change status sends only the fields that changed, then the device moves to the history", async () => {
  const t = devicesPage({
    patient: { devices: [fakeDevice("d1", "Active", "2026-03-01")] },
  });
  click(t.cards()[0].querySelector(".device-edit-button"));
  const panel = t.editor();
  assert.equal(panel.status.value, "Active");
  assert.equal(panel.reason.value, "Not applicable");
  panel.status.value = "Replacement needed";
  dispatch(panel.status, "change");
  // A new status is dated today.
  assert.equal(panel.dateField.input.value, "08/12/2026");
  panel.reason.value = "Socket no longer fits";
  click(panel.save);
  assert.deepEqual(t.sent[0], {
    action: "updateDevice",
    device_id: "d1",
    changes: {
      status: "Replacement needed",
      status_reason: "Socket no longer fits",
      status_change_date: "2026-12-08",
    },
  });
  await t.serverSays.ok({
    changed_fields: ["status", "status_reason", "status_change_date"],
    device: fakeDevice("d1", "Replacement needed", "2026-03-01", {
      status_change_date: "2026-12-08",
    }),
  });
  // Still worn until its replacement is added, so it stays on the card, now Sunshine.
  assert.equal(t.cards().length, 1);
  assert.equal(t.items().length, 0);
  assert.equal(t.cards()[0].querySelector(".badge").className, "badge badge-device-replacement");
  // ... with a Sunshine warning strip saying it is still being worn.
  assert.equal(
    t.cards()[0].querySelector(".device-card-strip").textContent,
    "Replacement needed: socket no longer fits. Still being worn until the new device is fitted."
  );
  assert.ok(t.cards()[0].classList.contains("device-card-replacement"));

  // Changing only the reason sends only the reason.
  click(t.cards()[0].querySelector(".device-edit-button"));
  const again = t.editor();
  again.reason.value = "Damaged components";
  click(again.save);
  assert.deepEqual(t.sent[1].changes, { status_reason: "Damaged components" });
  // Who fitted the device is never sent from here.
  assert.equal("fitted_by" in t.sent[1].changes, false);
  await t.serverSays.ok({
    changed_fields: ["status_reason"],
    device: fakeDevice("d1", "Abandoned", "2026-03-01"),
  });
  // A device no longer worn (here Abandoned) moves to the history.
  assert.equal(t.cards().length, 0);
  assert.equal(t.items().length, 1);
  assert.equal(t.items()[0].querySelector(".badge").textContent, "Abandoned");
  assert.equal(t.items()[0].querySelector(".device-edit-button").textContent, "Edit");
});

test("patient page 49. a Replacement needed device stays on the card until its replacement is added", async () => {
  const worn = fakeDevice("d1", "Replacement needed", "2026-03-01");
  // A replacement for another side, or another type, does not count.
  const otherSide = fakeDevice("d2", "Active", "2026-06-01", { side: "Left" });
  const walker = fakeDevice("d3", "Active", "2026-07-01", { device_type: "Walker" });
  const t = devicesPage({ patient: { devices: [walker, otherSide, worn] } });
  assert.deepEqual(
    t.cards().map((card) => card.dataset.deviceId),
    ["d3", "d2", "d1"]
  );

  // Adding the new right leg is the replacement: the old one moves to the history.
  click(t.section.querySelector(".add-device-button"));
  const form = t.form();
  form.type.value = "Prosthetic leg";
  dispatch(form.type, "change");
  form.side.value = "Right";
  dispatch(form.side, "change");
  click(form.save);
  assert.equal(t.sent.length, 1);
  await t.serverSays.ok({ device_id: "d4" });
  assert.deepEqual(
    t.cards().map((card) => card.dataset.deviceId),
    ["d4", "d3", "d2"]
  );
  assert.deepEqual(
    t.items().map((item) => [item.dataset.deviceId, item.querySelector(".badge").textContent]),
    [["d1", "Replacement needed"]]
  );
});

test("patient page 50. Consent signed on shows only while consent is Yes; Consent signed always keeps its Edit button", async () => {
  // fakePatient() has consent Yes, so the date shows.
  const t = patientPage();
  assert.equal(t.field("consent_signed_date").hidden, false);
  assert.match(t.field("consent_signed_date").textContent, /3 Sep 2026/);

  // Yes to No: the date hides, Consent signed and its Edit button stay.
  click(t.editButton("consent_signed"));
  t.editorInput("consent_signed").value = "no";
  click(t.field("consent_signed").querySelector(".editor-save"));
  assert.deepEqual(t.sent[0].changes, { consent_signed: "no" });
  await t.serverSays.ok({
    changed_fields: ["consent_signed"],
    patient: Object.assign(fakePatient(), { consent_signed: "no" }),
  });
  assert.equal(t.field("consent_signed_date").hidden, true);
  assert.equal(t.field("consent_signed").hidden, false);
  assert.ok(t.editButton("consent_signed"), "Consent signed keeps its Edit button");

  // No back to Yes: the date shows again, ready to fill in or change.
  click(t.editButton("consent_signed"));
  t.editorInput("consent_signed").value = "yes";
  click(t.field("consent_signed").querySelector(".editor-save"));
  await t.serverSays.ok({
    changed_fields: ["consent_signed"],
    patient: Object.assign(fakePatient(), { consent_signed: "yes" }),
  });
  assert.equal(t.field("consent_signed_date").hidden, false);
  assert.ok(t.editButton("consent_signed_date"), "the date can be edited once consent is Yes");

  // Consent not recorded at all: the date is hidden too, as on the Add patient form.
  const blank = patientPage({ patient: { consent_signed: "", consent_signed_date: "" } });
  assert.equal(blank.field("consent_signed_date").hidden, true);
  assert.ok(blank.editButton("consent_signed"));
});
