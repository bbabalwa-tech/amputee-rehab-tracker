/**
 * Amputee Rehab Tracker: Add patient page
 *
 * Runs in the browser on new-patient.html, which opens from the "Add
 * patient" button in the header of every page. A clinic coordinator fills in
 * the form and presses Save patient. The page sends the patient through the
 * addPatient action in backend/Code.gs and, once the server has saved them,
 * opens their new record (patient.html?id=...).
 *
 * Only full name and primary phone are required. Every field left empty is
 * left out of the request, so its cell on the Patients tab stays empty. The
 * server fills in the record ID, who added the patient, when, and their
 * starting status (active).
 *
 * What is in this file:
 *   Settings and field list   the form's sections and fields, in screen order
 *   building the form         buildForm() draws every section and field
 *   show and hide             second side level (Bilateral only) and the consent date (Yes only)
 *   reading the form          readForm() turns the boxes into the request, or a list of problems
 *   errors                    showProblems() marks each field, fills the summary, moves focus
 *   saving                    savePatient() sends addPatient, then opens the new record
 *   cancelling                cancelForm() asks before throwing away typed details
 *
 * shared.js is loaded before this file and holds signing in, postToServer(),
 * the loading and error panels, makeDateField() and the dropdown values
 * (PATIENT_CHOICES).
 *
 * Safety notes:
 *  - Every box has autocomplete off, so the browser does not keep patients'
 *    names, phone numbers and addresses in its list of past entries. On a
 *    clinic computer that several people share, the next person would see
 *    them as suggestions.
 *  - Messages from the server are put on the page with textContent, never
 *    innerHTML, so nothing in them can run as code.
 *  - Signing out empties the form (clearForm), so nothing typed stays on the
 *    page for the next person.
 */
"use strict";

// ---------------------------------------------------------------------------
// 1. Settings and the list of fields
// ---------------------------------------------------------------------------
// The form's sections and fields, top to bottom. This order is also the
// order the Tab key moves through them. The sections are the same as on the
// patient record page. Each field:
//   field     the Patients tab column it is saved in
//   label     the label above the box
//   type      text, phone, textarea, number (km), date or choice (a dropdown
//             filled from PATIENT_CHOICES in shared.js)
//   required  must be filled in before the form is sent
//   wide      takes the full width of the form on a wider screen
//   hint      a short line of help under the label
const FORM_SECTIONS = [
  {
    title: "Personal",
    fields: [
      { field: "full_name", label: "Full name", type: "text", required: true },
      { field: "date_of_birth", label: "Date of birth", type: "date" },
      { field: "gender", label: "Gender", type: "choice" },
      { field: "primary_phone", label: "Primary phone", type: "phone", required: true },
      { field: "alternate_phone", label: "Alternate phone", type: "phone" },
      { field: "next_of_kin_name", label: "Next of kin", type: "text" },
      { field: "next_of_kin_phone", label: "Next of kin phone", type: "phone" },
      { field: "physical_address", label: "Physical address", type: "textarea", wide: true },
    ],
  },
  {
    title: "Care",
    fields: [
      { field: "nearest_clinic", label: "Nearest clinic", type: "text" },
      { field: "distance_to_clinic_km", label: "Distance to clinic (km)", type: "number" },
      { field: "assigned_practitioner", label: "Assigned practitioner", type: "text" },
    ],
  },
  {
    title: "Amputation and fitting",
    fields: [
      { field: "amputation_side", label: "Amputation side", type: "choice" },
      // The label changes to "(right side)" for a Bilateral patient: see
      // updateAmputationFields().
      { field: "amputation_level", label: "Amputation level", type: "choice" },
      // Shown only when the side is Bilateral.
      { field: "second_side_level", label: "Second side level (left side)", type: "choice" },
      { field: "amputation_date", label: "Amputation date", type: "date" },
      { field: "amputation_cause", label: "Amputation cause", type: "choice" },
      { field: "assessment_date", label: "Assessment date", type: "date" },
      { field: "fitting_date", label: "Fitting date", type: "date" },
    ],
  },
  {
    title: "Consent",
    fields: [
      { field: "consent_signed", label: "Consent signed", type: "choice" },
      // Shown only when consent is Yes.
      { field: "consent_signed_date", label: "Consent signed on", type: "date" },
      {
        field: "consent_document_link",
        label: "Consent document",
        type: "text",
        wide: true,
        hint: "Where the signed form is kept, for example its Google Drive link or file number.",
      },
    ],
  },
];

// The first, empty option of every dropdown. Leaving it chosen sends
// nothing, so the cell stays empty. (The amputation dropdowns also have
// "Not recorded" as a value of their own, for "we asked, and nobody knows".)
const NOT_CHOSEN = "Not chosen yet";

// The amputation level's label for a Bilateral patient. The server keeps
// the right side in amputation_level and the left in second_side_level (see
// AMPUTATION_CHOICES in backend/Code.gs).
const RIGHT_SIDE_LEVEL_LABEL = "Amputation level (right side)";

// Asked before Cancel throws away a form that has something typed in it.
const DISCARD_QUESTION = "Discard this new patient? Any details you have typed will be lost.";

// Where Cancel goes.
const DASHBOARD_PAGE = "index.html";

// One entry per field, filled by buildForm():
//   { info, wrapper, label, control, error, dateField }
// control is the box, dropdown or (for a date) the dd/mm/yyyy text box.
const controls = new Map();

// True while the Save request is on its way, so a second press does nothing.
let saving = false;

// ---------------------------------------------------------------------------
// 2. Start up
// ---------------------------------------------------------------------------
buildForm();
startPage({ viewId: "new-patient-view", load: showForm, clear: clearForm });

/**
 * Called once someone is signed in. There is nothing to fetch: the form is
 * already on the page. The server checks the Staff list when Save is pressed.
 */
function showForm() {
  showAccount(signedInEmailFromToken());
  showState("ready");
}

// ---------------------------------------------------------------------------
// 3. Building the form
// ---------------------------------------------------------------------------
/** Draws every section and field into the form, and wires up its buttons. */
function buildForm() {
  const form = document.getElementById("new-patient-form");
  const sections = document.getElementById("form-sections");
  sections.replaceChildren();
  FORM_SECTIONS.forEach((section, index) => {
    const element = document.createElement("section");
    element.className = "detail-group form-section";
    const headingId = "form-section-" + (index + 1);
    element.setAttribute("aria-labelledby", headingId);
    const heading = document.createElement("h2");
    heading.className = "detail-group-title";
    heading.id = headingId;
    heading.textContent = section.title;
    const grid = document.createElement("div");
    grid.className = "form-grid";
    section.fields.forEach((info) => grid.appendChild(buildField(info)));
    element.append(heading, grid);
    sections.appendChild(element);
  });

  controls.get("amputation_side").control.addEventListener("change", updateAmputationFields);
  controls.get("consent_signed").control.addEventListener("change", updateConsentFields);
  updateAmputationFields();
  updateConsentFields();

  // Enter in a one-line box must not send the form: a coordinator pressing
  // Enter to "go to the next box" would otherwise save a half-filled
  // patient. Only the Save button sends it. Enter in the address box
  // (a textarea) still starts a new line, and Enter on a button still
  // presses it.
  form.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.tagName === "INPUT") event.preventDefault();
  });
  // A browser can still try to send a form in other ways. It never goes
  // anywhere: saving is only done by savePatient().
  form.addEventListener("submit", (event) => event.preventDefault());

  document.getElementById("save-patient-button").addEventListener("click", savePatient);
  document.getElementById("cancel-patient-button").addEventListener("click", cancelForm);
}

/** One field: its label, its box, an optional hint and a place for its error. */
function buildField(info) {
  const id = "np-" + info.field;
  const errorId = id + "-error";
  const wrapper = document.createElement("div");
  wrapper.className = info.wide ? "form-field form-field-wide" : "form-field";
  wrapper.dataset.field = info.field;

  const label = document.createElement("label");
  label.htmlFor = id;
  const labelText = document.createElement("span");
  labelText.textContent = info.label;
  label.appendChild(labelText);
  if (info.required) {
    // The star is for sighted people. A screen reader hears "required" from
    // aria-required on the box instead.
    const star = document.createElement("span");
    star.className = "required-mark";
    star.setAttribute("aria-hidden", "true");
    star.textContent = " *";
    label.appendChild(star);
  }

  const error = document.createElement("p");
  error.className = "field-error";
  error.id = errorId;
  error.hidden = true;

  let control;
  let dateField = null;
  if (info.type === "date") {
    dateField = makeDateField(id, errorId, "");
    control = dateField.input;
  } else if (info.type === "choice") {
    control = document.createElement("select");
    control.className = "input";
    control.id = id;
    fillSelect(control, PATIENT_CHOICES[info.field], NOT_CHOSEN);
  } else if (info.type === "textarea") {
    control = document.createElement("textarea");
    control.className = "input";
    control.id = id;
    control.rows = 3;
  } else {
    control = document.createElement("input");
    control.className = "input";
    control.id = id;
    if (info.type === "phone") {
      // type="tel" brings up the number keypad on a phone and keeps the
      // value as typed, leading 0 included.
      control.type = "tel";
      control.inputMode = "tel";
    } else if (info.type === "number") {
      control.type = "number";
      control.inputMode = "decimal";
      control.min = "0";
      control.step = "any";
    } else {
      control.type = "text";
    }
  }
  control.autocomplete = "off";
  if (info.required) control.setAttribute("aria-required", "true");

  const describedBy = [errorId];
  const parts = [label];
  if (info.hint) {
    const hint = document.createElement("p");
    hint.className = "field-hint";
    hint.id = id + "-hint";
    hint.textContent = info.hint;
    describedBy.unshift(hint.id);
    parts.push(hint);
  }
  control.setAttribute("aria-describedby", describedBy.join(" "));
  parts.push(dateField ? dateField.element : control, error);
  wrapper.append(...parts);

  controls.set(info.field, { info, wrapper, label: labelText, control, error, dateField });
  return wrapper;
}

// ---------------------------------------------------------------------------
// 4. Show and hide
// ---------------------------------------------------------------------------
/**
 * Second side level only shows for a Bilateral patient, and the amputation
 * level then says it is the right side. Changing the side away from
 * Bilateral empties the second side level, so it can never be sent for a
 * side the patient does not have (the server would refuse it).
 */
function updateAmputationFields() {
  const bilateral = controls.get("amputation_side").control.value === BILATERAL;
  controls.get("amputation_level").label.textContent = bilateral
    ? RIGHT_SIDE_LEVEL_LABEL
    : controls.get("amputation_level").info.label;
  setFieldShown("second_side_level", bilateral);
}

/** The consent date only shows once consent is Yes; otherwise it is emptied. */
function updateConsentFields() {
  setFieldShown("consent_signed_date", controls.get("consent_signed").control.value === "yes");
}

/** Shows or hides one field. Hiding it also empties it and clears its error. */
function setFieldShown(field, shown) {
  const entry = controls.get(field);
  entry.wrapper.hidden = !shown;
  if (!shown) {
    entry.control.value = "";
    markField(field, "");
  }
}

// ---------------------------------------------------------------------------
// 5. Reading the form
// ---------------------------------------------------------------------------
/**
 * Turns the form into the request's patient object. Returns
 * { patient, problems } where problems is a list of { field, message }.
 * Empty and hidden fields are left out of patient altogether (not sent as
 * ""), so nothing is written to their cells.
 */
function readForm() {
  const patient = {};
  const problems = [];
  controls.forEach((entry, field) => {
    if (entry.wrapper.hidden) return;
    let value;
    if (entry.dateField) {
      const read = entry.dateField.read();
      if (read.error) {
        problems.push({ field, message: read.error });
        return;
      }
      value = read.value;
    } else {
      value = String(entry.control.value || "").trim();
    }

    if (value === "") {
      if (entry.info.required) problems.push({ field, message: requiredMessage(entry.info) });
      return;
    }
    if (entry.info.type === "number") {
      const km = Number(value);
      if (!isFinite(km) || km <= 0) {
        problems.push({
          field,
          message: "Type the distance in kilometres as a number above 0, for example 12.5.",
        });
        return;
      }
    }
    patient[field] = value;
  });
  return { patient, problems };
}

/** "Type the patient's full name." and so on, for a required field left empty. */
function requiredMessage(info) {
  return "Type the patient's " + info.label.toLowerCase() + ".";
}

// ---------------------------------------------------------------------------
// 6. Errors
// ---------------------------------------------------------------------------
/**
 * Marks each field in problems, puts a line in the summary above the form
 * (a live region, so a screen reader reads it out), and moves focus to the
 * first field with a problem. generalMessage, when given, is a problem that
 * belongs to no one field; it goes in the summary on its own.
 */
function showProblems(problems, generalMessage) {
  clearProblems();
  problems.forEach((problem) => markField(problem.field, problem.message));
  const summary = document.getElementById("form-error-summary");
  if (problems.length > 0) {
    const labels = problems.map((problem) => controls.get(problem.field).label.textContent);
    summary.textContent =
      (problems.length === 1
        ? "Please check 1 field: "
        : "Please check " + problems.length + " fields: ") +
      labels.join(", ") +
      ".";
    controls.get(problems[0].field).control.focus();
  } else {
    summary.textContent = generalMessage || "";
    if (generalMessage) summary.focus();
  }
}

/** Puts a message under one field and marks its box as invalid, or clears both for "". */
function markField(field, message) {
  const entry = controls.get(field);
  entry.error.textContent = message;
  entry.error.hidden = !message;
  if (message) {
    entry.control.setAttribute("aria-invalid", "true");
  } else {
    entry.control.removeAttribute("aria-invalid");
  }
}

/** Clears every field's error and the summary. */
function clearProblems() {
  controls.forEach((entry, field) => markField(field, ""));
  document.getElementById("form-error-summary").textContent = "";
}

/**
 * Which field a refusal from the server is about, or "" when it is about
 * none of the form's fields. The server's messages start with the column
 * name ("fitting_date must be a date written as YYYY-MM-DD, ...") or list
 * the missing ones ("Missing required field(s): full_name, primary_phone.").
 */
function fieldForServerMessage(message) {
  const missing = /^Missing required field\(s\): ([a-z_]+)/.exec(message);
  if (missing && controls.has(missing[1])) return missing[1];
  const first = /^([a-z_]+) /.exec(message);
  if (first && controls.has(first[1])) return first[1];
  return "";
}

/**
 * The server's message with each column name swapped for the label a nurse
 * sees: "fitting_date must be ..." becomes '"Fitting date" must be ...'.
 * \b (a word boundary) makes "consent_signed" match only on its own, not
 * inside "consent_signed_date", because _ counts as part of a word.
 */
function readableServerMessage(message) {
  const names = Array.from(controls.keys());
  const pattern = new RegExp("\\b(" + names.join("|") + ")\\b", "g");
  return message.replace(pattern, (field) => '"' + controls.get(field).label.textContent + '"');
}

// ---------------------------------------------------------------------------
// 7. Saving
// ---------------------------------------------------------------------------
/**
 * The Save patient button. Checks the form, sends addPatient, and opens the
 * new patient's record once the server has saved them. When the form or the
 * server finds a problem, the form keeps everything that was typed.
 */
async function savePatient() {
  if (saving) return;
  const { patient, problems } = readForm();
  if (problems.length > 0) {
    showProblems(problems);
    return;
  }
  clearProblems();
  setSaving(true);
  try {
    const data = await postToServer({ action: "addPatient", patient });
    // Stay "saving" while the new page opens, so Save can't be pressed twice.
    window.location.href = patientPageUrl(data.patient_id);
  } catch (err) {
    setSaving(false);
    if (err.code === "auth_required" || err.code === "not_allowed") {
      showLoadError(err);
      return;
    }
    const reason = err.serverMessage || "";
    const field = reason ? fieldForServerMessage(reason) : "";
    if (field) {
      showProblems([{ field, message: readableServerMessage(reason) }]);
    } else {
      showProblems(
        [],
        "The patient was not saved. " + (reason ? readableServerMessage(reason) : err.message)
      );
    }
  }
}

/** Turns the in-flight look on or off: spinner on Save, both buttons disabled. */
function setSaving(on) {
  saving = on;
  const save = document.getElementById("save-patient-button");
  const cancel = document.getElementById("cancel-patient-button");
  setBusy([save, cancel], save, on);
  if (on) {
    save.setAttribute("aria-disabled", "true");
  } else {
    save.removeAttribute("aria-disabled");
  }
}

// ---------------------------------------------------------------------------
// 8. Cancelling and clearing
// ---------------------------------------------------------------------------
/** The Cancel button: back to the dashboard, asking first if anything was typed. */
function cancelForm() {
  if (saving) return;
  if (formHasContent() && !window.confirm(DISCARD_QUESTION)) return;
  window.location.href = DASHBOARD_PAGE;
}

/** True when any box has something typed or chosen in it. */
function formHasContent() {
  let found = false;
  controls.forEach((entry) => {
    if (String(entry.control.value || "").trim() !== "") found = true;
  });
  return found;
}

/** Empties every box and error (startPage calls this on sign out). */
function clearForm() {
  controls.forEach((entry) => {
    entry.control.value = "";
  });
  updateAmputationFields();
  updateConsentFields();
  clearProblems();
  setSaving(false);
}
