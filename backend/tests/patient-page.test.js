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
    amputation_level: "transtibial",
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

/**
 * The patient page with a fake patient on it. Requests are recorded in
 * `sent` and wait until the test calls serverSays.ok(data) or
 * serverSays.fail(message, code).
 */
function patientPage() {
  const loaded = loadScripts(["shared.js", "patient.js"], { search: "?id=p1" });
  const { page, document } = loaded;
  const sent = [];
  const waiting = [];
  page.postToServer = (body) => {
    sent.push(plain(body));
    return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  };
  page.renderPatient(fakePatient());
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
  // All 24 Patients tab columns have a place on the page.
  assert.equal(vm.runInContext("fieldContainers", t.page).size, 24);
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
