/**
 * Offline tests for the Add patient page (new-patient.html with
 * new-patient.js, Session 14.5).
 *
 * Like patient-page.test.js, the page's scripts are loaded into a sandbox
 * with the small pretend page from fake-dom.js, in the order
 * new-patient.html loads them (shared.js, then new-patient.js). The network
 * call is replaced by a stand-in, so nothing is sent. Only fake patients
 * are used.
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

/** Values made in the sandbox, as ordinary Node values (see page.test.js). */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

/** Lets the page finish what it does after an answer (the code after "await"). */
function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * The Add patient page, signed in and showing the form. Requests are
 * recorded in `sent` and wait until the test calls serverSays.ok(data) or
 * serverSays.fail(message, code). `confirmAnswers` is what the pretend
 * "Discard this new patient?" dialog answers, one per question asked; the
 * questions asked are kept in `confirmQuestions`.
 */
function newPatientPage() {
  const document = makeDocument();
  // The pretend page makes each element the first time it is asked for, all
  // side by side. Put the sections inside the form, as new-patient.html
  // does, so a key press in a box travels up to the form.
  document.getElementById("new-patient-form").appendChild(document.getElementById("form-sections"));
  const confirmQuestions = [];
  const confirmAnswers = [];
  const window = {
    location: { search: "", href: "new-patient.html" },
    confirm: (question) => {
      confirmQuestions.push(question);
      return confirmAnswers.shift();
    },
  };
  const page = vm.createContext({
    window,
    document,
    Option: document.Option,
    URLSearchParams,
    atob,
    setTimeout: () => 0,
    clearTimeout: () => {},
  });
  ["shared.js", "new-patient.js"].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), "utf8"), page, { filename: file });
  });

  const sent = [];
  const waiting = [];
  page.postToServer = (body) => {
    sent.push(plain(body));
    return new Promise((resolve, reject) => waiting.push({ resolve, reject }));
  };
  page.showForm();

  const entry = (field) => vm.runInContext("controls", page).get(field);
  return {
    page,
    window,
    document,
    sent,
    confirmQuestions,
    confirmAnswers,
    entry,
    control: (field) => entry(field).control,
    errorOf: (field) => entry(field).error,
    saveButton: document.getElementById("save-patient-button"),
    cancelButton: document.getElementById("cancel-patient-button"),
    summary: document.getElementById("form-error-summary"),
    /** Types into a box, or picks a dropdown value, the way a browser reports it. */
    fill(field, value) {
      const control = entry(field).control;
      control.value = value;
      dispatch(control, "change");
    },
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
  };
}

/** The section titles and, for each, its fields in screen order. */
function sectionsOnScreen(document) {
  return document.getElementById("form-sections").children.map((section) => ({
    title: section.querySelector("h2").textContent,
    fields: section.querySelectorAll(".form-field").map((wrapper) => wrapper.dataset.field),
  }));
}

// ---------------------------------------------------------------------------
// The form
// ---------------------------------------------------------------------------

test("new patient page 1. the form has the right fields in the right sections, in tab order", () => {
  const t = newPatientPage();
  assert.deepEqual(sectionsOnScreen(t.document), [
    {
      title: "Personal",
      fields: [
        "full_name",
        "date_of_birth",
        "gender",
        "primary_phone",
        "alternate_phone",
        "next_of_kin_name",
        "next_of_kin_phone",
        "physical_address",
      ],
    },
    {
      title: "Care",
      fields: ["nearest_clinic", "distance_to_clinic_km", "assigned_practitioner"],
    },
    {
      title: "Amputation and fitting",
      fields: [
        "amputation_side",
        "amputation_level",
        "second_side_level",
        "amputation_date",
        "amputation_cause",
        "assessment_date",
        "fitting_date",
      ],
    },
    {
      title: "Consent",
      fields: ["consent_signed", "consent_signed_date", "consent_document_link"],
    },
  ]);

  // Only the two required fields are marked required, with a star and aria-required.
  vm.runInContext("controls", t.page).forEach((entry, field) => {
    const required = field === "full_name" || field === "primary_phone";
    assert.equal(entry.control.getAttribute("aria-required"), required ? "true" : null, field);
    assert.equal(Boolean(entry.wrapper.querySelector(".required-mark")), required, field);
    // Every box has a visible label pointing at it, and no autofill history.
    assert.equal(entry.wrapper.querySelector("label").htmlFor, entry.control.id, field);
    assert.equal(entry.control.autocomplete, "off", field);
  });

  // Phones are tel boxes (keypad on a phone, value kept as typed); the
  // address is a textarea; the dates are dd/mm/yyyy boxes from shared.js.
  assert.equal(t.control("primary_phone").type, "tel");
  assert.equal(t.control("physical_address").tagName, "TEXTAREA");
  assert.equal(t.control("fitting_date").placeholder, "dd/mm/yyyy");
  assert.equal(t.control("distance_to_clinic_km").type, "number");
  // The dropdowns start empty ("Not chosen yet") and use the Sheet's values.
  const side = t.control("amputation_side");
  assert.deepEqual(
    side.children.map((option) => option.value),
    ["", "Left", "Right", "Bilateral", "Not recorded"]
  );
  assert.equal(side.children[0].textContent, "Not chosen yet");
  assert.deepEqual(
    t.control("consent_signed").children.map((option) => option.value),
    ["", "yes", "no"]
  );
  // Second side level and the consent date wait until they apply.
  assert.equal(t.entry("second_side_level").wrapper.hidden, true);
  assert.equal(t.entry("consent_signed_date").wrapper.hidden, true);
});

test("new patient page 2. saving only name and phone sends just those two, then opens the new record", async () => {
  const t = newPatientPage();
  t.fill("full_name", "  TEST Only Required  ");
  t.fill("primary_phone", "0821234567");
  click(t.saveButton);
  assert.deepEqual(t.sent, [
    {
      action: "addPatient",
      patient: { full_name: "TEST Only Required", primary_phone: "0821234567" },
    },
  ]);
  await t.serverSays.ok({ patient_id: "new-123" });
  assert.equal(t.window.location.href, "patient.html?id=new-123");
});

test("new patient page 3. a blank full name is shown at that field, and nothing is sent", () => {
  const t = newPatientPage();
  t.fill("primary_phone", "0821234567");
  click(t.saveButton);
  assert.equal(t.sent.length, 0);
  assert.equal(t.errorOf("full_name").hidden, false);
  assert.equal(t.errorOf("full_name").textContent, "Type the patient's full name.");
  assert.equal(t.control("full_name").getAttribute("aria-invalid"), "true");
  assert.match(t.control("full_name").getAttribute("aria-describedby"), /np-full_name-error/);
  // The summary (a live region) says which field, and focus goes there.
  assert.equal(t.summary.textContent, "Please check 1 field: Full name.");
  assert.equal(t.document.activeElement, t.control("full_name"));
  assert.equal(t.errorOf("primary_phone").hidden, true);
});

test("new patient page 4. a blank primary phone is shown at that field, and nothing is sent", () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST No Phone");
  t.fill("primary_phone", "   ");
  click(t.saveButton);
  assert.equal(t.sent.length, 0);
  assert.equal(t.errorOf("primary_phone").textContent, "Type the patient's primary phone.");
  assert.equal(t.control("primary_phone").getAttribute("aria-invalid"), "true");
  assert.equal(t.document.activeElement, t.control("primary_phone"));

  // Both blank: both marked, focus on the first one.
  t.fill("full_name", "");
  click(t.saveButton);
  assert.equal(t.summary.textContent, "Please check 2 fields: Full name, Primary phone.");
  assert.equal(t.document.activeElement, t.control("full_name"));
  assert.equal(t.sent.length, 0);
});

test("new patient page 5. Bilateral shows second side level; another side hides and empties it", async () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST Bilateral");
  t.fill("primary_phone", "0821234567");
  t.fill("amputation_side", "Bilateral");
  assert.equal(t.entry("second_side_level").wrapper.hidden, false);
  assert.equal(t.entry("amputation_level").label.textContent, "Amputation level (right side)");
  assert.equal(t.entry("second_side_level").label.textContent, "Second side level (left side)");
  t.fill("amputation_level", "Transfemoral (above knee)");
  t.fill("second_side_level", "Transtibial (below knee)");

  // Changing away from Bilateral hides the second level and clears its value.
  t.fill("amputation_side", "Left");
  assert.equal(t.entry("second_side_level").wrapper.hidden, true);
  assert.equal(t.control("second_side_level").value, "");
  assert.equal(t.entry("amputation_level").label.textContent, "Amputation level");

  click(t.saveButton);
  // The Session 13 names, never the old single value, and no second level.
  assert.deepEqual(t.sent[0].patient, {
    full_name: "TEST Bilateral",
    primary_phone: "0821234567",
    amputation_side: "Left",
    amputation_level: "Transfemoral (above knee)",
  });

  // Bilateral again sends both levels.
  await t.serverSays.fail("Google is busy.");
  t.fill("amputation_side", "Bilateral");
  t.fill("second_side_level", "Transtibial (below knee)");
  click(t.saveButton);
  assert.equal(t.sent[1].patient.amputation_side, "Bilateral");
  assert.equal(t.sent[1].patient.second_side_level, "Transtibial (below knee)");
  assert.equal("amputation_level_legacy" in t.sent[1].patient, false);
});

test("new patient page 6. consent No hides the consent date and empties it", () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST Consent");
  t.fill("primary_phone", "0821234567");
  t.fill("consent_signed", "yes");
  assert.equal(t.entry("consent_signed_date").wrapper.hidden, false);
  t.fill("consent_signed_date", "03/09/2026");

  t.fill("consent_signed", "no");
  assert.equal(t.entry("consent_signed_date").wrapper.hidden, true);
  assert.equal(t.control("consent_signed_date").value, "");
  click(t.saveButton);
  assert.deepEqual(t.sent[0].patient, {
    full_name: "TEST Consent",
    primary_phone: "0821234567",
    consent_signed: "no",
  });
});

test("new patient page 7. Enter in a one-line box does not send the form; in the address it is a new line", () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST Enter");
  t.fill("primary_phone", "0821234567");
  t.control("full_name").focus();
  const inName = pressKey(t.document, "Enter");
  assert.equal(inName.defaultPrevented, true);
  t.control("fitting_date").focus();
  assert.equal(pressKey(t.document, "Enter").defaultPrevented, true);
  assert.equal(t.sent.length, 0);

  t.control("physical_address").focus();
  assert.equal(pressKey(t.document, "Enter").defaultPrevented, false);
  assert.equal(t.sent.length, 0);

  // A submit the browser tries anyway goes nowhere.
  const submit = dispatch(t.document.getElementById("new-patient-form"), "submit");
  assert.equal(submit.defaultPrevented, true);
  assert.equal(t.sent.length, 0);
});

test("new patient page 8. Save is disabled with a spinner while the request is on its way", async () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST Busy");
  t.fill("primary_phone", "0821234567");
  click(t.saveButton);
  assert.equal(t.saveButton.disabled, true);
  assert.equal(t.saveButton.getAttribute("aria-disabled"), "true");
  assert.equal(t.saveButton.getAttribute("aria-busy"), "true");
  assert.ok(t.saveButton.classList.contains("is-busy"));
  assert.equal(t.cancelButton.disabled, true);
  // A second press, even one that gets through, sends nothing more.
  vm.runInContext("savePatient()", t.page);
  assert.equal(t.sent.length, 1);

  await t.serverSays.fail("Google is busy.");
  assert.equal(t.saveButton.disabled, false);
  assert.equal(t.saveButton.getAttribute("aria-disabled"), null);
  assert.equal(t.cancelButton.disabled, false);
});

test("new patient page 9. a refusal from the server shows at its field, and the form keeps everything", async () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST Server Says No");
  t.fill("primary_phone", "0821234567");
  t.fill("nearest_clinic", "Test Clinic");
  t.fill("fitting_date", "01/11/2026");
  click(t.saveButton);
  assert.equal(t.sent[0].patient.fitting_date, "2026-11-01");
  await t.serverSays.fail(
    "fitting_date must be a date written as YYYY-MM-DD, for example 2026-12-18."
  );

  assert.equal(t.errorOf("fitting_date").hidden, false);
  assert.equal(
    t.errorOf("fitting_date").textContent,
    '"Fitting date" must be a date written as YYYY-MM-DD, for example 2026-12-18.'
  );
  assert.equal(t.document.activeElement, t.control("fitting_date"));
  assert.equal(t.summary.textContent, "Please check 1 field: Fitting date.");
  // Nothing typed was lost, and the page did not move.
  assert.equal(t.control("full_name").value, "TEST Server Says No");
  assert.equal(t.control("nearest_clinic").value, "Test Clinic");
  assert.equal(t.control("fitting_date").value, "01/11/2026");
  assert.equal(t.window.location.href, "new-patient.html");

  // A refusal about no one field goes in the summary at the top.
  click(t.saveButton);
  await t.serverSays.fail("Not a column on the Patients tab: nickname.");
  assert.equal(
    t.summary.textContent,
    "The patient was not saved. Not a column on the Patients tab: nickname."
  );
  assert.equal(t.errorOf("fitting_date").hidden, true);
  assert.equal(t.control("full_name").value, "TEST Server Says No");

  // A column name inside a longer word is not swapped by mistake.
  const readable = vm.runInContext(
    'readableServerMessage("consent_signed_date and consent_signed")',
    t.page
  );
  assert.equal(readable, '"Consent signed on" and "Consent signed"');
});

test("new patient page 10. Cancel asks first when something was typed, and not when the form is empty", () => {
  const t = newPatientPage();
  click(t.cancelButton);
  assert.deepEqual(t.confirmQuestions, []);
  assert.equal(t.window.location.href, "index.html");

  const u = newPatientPage();
  u.fill("next_of_kin_name", "TEST Relative");
  u.confirmAnswers.push(false);
  click(u.cancelButton);
  assert.deepEqual(u.confirmQuestions, [
    "Discard this new patient? Any details you have typed will be lost.",
  ]);
  // "Cancel" in the dialog: stay, with everything still there.
  assert.equal(u.window.location.href, "new-patient.html");
  assert.equal(u.control("next_of_kin_name").value, "TEST Relative");

  u.confirmAnswers.push(true);
  click(u.cancelButton);
  assert.equal(u.window.location.href, "index.html");
});

test("new patient page 11. every filled-in field is sent under its column; blank ones are left out", () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST Full Form");
  t.fill("date_of_birth", "14/03/1960");
  t.fill("gender", "female");
  t.fill("primary_phone", "0821234567");
  t.fill("next_of_kin_name", "TEST Relative");
  t.fill("next_of_kin_phone", "0839876543");
  t.fill("physical_address", "12 Test Street\nGugulethu");
  t.fill("distance_to_clinic_km", "12.5");
  t.fill("amputation_side", "Right");
  t.fill("amputation_level", "Transtibial (below knee)");
  t.fill("amputation_cause", "diabetes");
  t.fill("fitting_date", "1/11/2026");
  t.fill("consent_signed", "yes");
  t.fill("consent_signed_date", "15/08/2026");
  t.fill("consent_document_link", "Consent folder, file 0042");
  click(t.saveButton);
  assert.deepEqual(t.sent[0].patient, {
    full_name: "TEST Full Form",
    date_of_birth: "1960-03-14",
    gender: "female",
    primary_phone: "0821234567",
    next_of_kin_name: "TEST Relative",
    next_of_kin_phone: "0839876543",
    physical_address: "12 Test Street\nGugulethu",
    distance_to_clinic_km: "12.5",
    amputation_side: "Right",
    amputation_level: "Transtibial (below knee)",
    amputation_cause: "diabetes",
    fitting_date: "2026-11-01",
    consent_signed: "yes",
    consent_signed_date: "2026-08-15",
    consent_document_link: "Consent folder, file 0042",
  });
});

test("new patient page 12. a wrong date or distance is caught on the page, before anything is sent", () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST Typos");
  t.fill("primary_phone", "0821234567");
  t.fill("amputation_date", "31/02/2026");
  t.fill("distance_to_clinic_km", "-4");
  click(t.saveButton);
  assert.equal(t.sent.length, 0);
  assert.match(t.errorOf("amputation_date").textContent, /dd\/mm\/yyyy/);
  assert.match(t.errorOf("distance_to_clinic_km").textContent, /above 0/);
  assert.equal(
    t.summary.textContent,
    "Please check 2 fields: Distance to clinic (km), Amputation date."
  );
  assert.equal(t.document.activeElement, t.control("distance_to_clinic_km"));
});

test("new patient page 13. signing out empties the form", () => {
  const t = newPatientPage();
  t.fill("full_name", "TEST Shared Computer");
  t.fill("amputation_side", "Bilateral");
  t.fill("second_side_level", "Other");
  click(t.saveButton); // primary phone is missing, so errors show
  click(t.document.getElementById("sign-out-button"));
  assert.equal(t.control("full_name").value, "");
  assert.equal(t.control("second_side_level").value, "");
  assert.equal(t.entry("second_side_level").wrapper.hidden, true);
  assert.equal(t.summary.textContent, "");
  assert.equal(t.document.getElementById("signed-out-state").hidden, false);
  assert.equal(t.document.getElementById("new-patient-view").hidden, true);
});

test("new patient page 14. every page's header has the Add patient button; it is marked current on its own page", () => {
  for (const file of ["index.html", "patient.html", "insights.html", "new-patient.html"]) {
    const html = fs.readFileSync(path.join(ROOT, file), "utf8");
    const nav = /<nav class="header-nav"[\s\S]*?<\/nav>/.exec(html)[0];
    const action = /<a class="header-nav-action" href="new-patient.html"([^>]*)>/.exec(nav);
    assert.ok(action, file + " has the Add patient button in its header");
    assert.match(nav, /Add patient\s*<\/a>/, file);
    assert.equal(
      /aria-current="page"/.test(action[1]),
      file === "new-patient.html",
      file + ": aria-current only on the Add patient page"
    );
  }
  // The Save button is a plain button, so pressing Enter in the form can never submit it.
  const html = fs.readFileSync(path.join(ROOT, "new-patient.html"), "utf8");
  assert.match(
    html,
    /<button type="button" class="action-button button-primary" id="save-patient-button">/
  );
  assert.match(
    html,
    /<form class="details-card new-patient-form" id="new-patient-form" novalidate>/
  );
});
