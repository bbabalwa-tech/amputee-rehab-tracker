/**
 * Amputee Rehab Tracker: patient record page
 *
 * Runs in the browser on patient.html, which opens when someone presses a
 * patient's name on the dashboard. The address says which patient, for
 * example patient.html?id=81dc9bdb-52d0-4dc2-8f4e-1c6a2b3f9e07. That id is
 * the random patient_id from the Patients tab; it holds no personal details.
 *
 * The page asks the web app for that patient (the getPatient action in
 * backend/Code.gs) and shows, from top to bottom:
 *   summary card       name, status, phone, next of kin
 *   patient details    every other column of the Patients tab, in groups
 *   banner             "No upcoming follow-ups scheduled", when an active patient has none
 *   follow-up history  every follow-up for this patient, newest first
 *   add a follow-up    a small form that saves through the addFollowup action,
 *                      with the clinical observations once someone was reached
 *
 * Each follow-up in the history has its own Edit button too. It opens a small
 * panel to change how the contact went, the method, the five clinical
 * observations and the notes, and saves through the updateFollowup action.
 *
 * Every detail except the record's own dates has an Edit button. It turns the
 * value into a box to type in (or a dropdown, or a date field), with Save and
 * Cancel. Save sends only that one field through the updatePatient action.
 *
 * What is in this file:
 *   Settings and field list   the dropdown values, labels and layout of every field
 *   loadPatient()             shows "loading", fetches the patient, then shows them or an error
 *   renderPatient()           puts the summary, details and history on the page
 *   editing a field           openEditor() shows the box, saveEdit() saves it
 *   date fields               makeDateField(): a dd/mm/yyyy text box with a "Pick date" button
 *   follow-up history         renderTimeline() builds the newest-first list, with late badges
 *   clinical observations     makeClinicalSection(): the five dropdowns (socket fit, device,
 *                             pain, skin, action needed), shown once someone was reached
 *   editing a follow-up       openFollowupEditor() shows the panel, saveFollowupEdit() saves it
 *   upcoming banner           updateUpcomingBanner() shows or hides the warning
 *   adding a follow-up        the form at the bottom, saveNewFollowup() saves it,
 *                             after checking for a planned follow-up it would repeat
 *
 * shared.js is loaded before this file and holds signing in, postToServer(),
 * the loading and error panels, toasts and the date helpers.
 *
 * Safety notes:
 *  - Every value from the server is put on the page with textContent, never
 *    innerHTML, so nothing typed into the Sheet can run as code here.
 *  - The consent document link only becomes a clickable link when it starts
 *    with https://. Anything else (for example "javascript:...") is shown as
 *    plain text, so a bad value in the Sheet cannot run code when clicked.
 *  - The page title stays "Patient record", never the patient's name, so the
 *    name is not kept in browser history or tab lists.
 */
"use strict";

// ---------------------------------------------------------------------------
// 1. Settings and the list of fields
// ---------------------------------------------------------------------------
// The dropdown values. They MUST match PATIENT_CHOICES and FOLLOWUP_CHOICES in
// backend/Code.gs (which match the Sheet's own dropdowns): the server refuses
// anything else. Each entry is [value saved in the Sheet, label on screen].
const CHOICES = {
  gender: [
    ["female", "Female"],
    ["male", "Male"],
    ["other", "Other"],
    ["prefer not to say", "Prefer not to say"],
  ],
  amputation_level: [
    ["transtibial", "Transtibial (below knee)"],
    ["transfemoral", "Transfemoral (above knee)"],
    ["bilateral", "Bilateral (both legs)"],
    ["upper limb", "Upper limb"],
    ["other", "Other"],
  ],
  amputation_cause: [
    ["diabetes", "Diabetes"],
    ["trauma", "Trauma"],
    ["vascular", "Vascular"],
    ["congenital", "Congenital"],
    ["infection", "Infection"],
    ["cancer", "Cancer"],
    ["other", "Other"],
  ],
  consent_signed: [
    ["yes", "Yes"],
    ["no", "No"],
  ],
  status: [
    ["active", "Active"],
    ["inactive", "Inactive"],
    ["lost_to_follow_up", "Lost to follow-up"],
    ["deceased", "Deceased"],
  ],
  followup_type: [
    ["week_2", "Week 2"],
    ["week_6", "Week 6"],
    ["month_3", "Month 3"],
    ["month_6", "Month 6"],
    ["year_1", "Year 1"],
    ["ad_hoc", "Ad hoc"],
  ],
  contact_successful: [
    ["yes", "Reached"],
    ["partial", "Partly reached"],
    ["no", "No answer"],
  ],
  contact_method: [
    ["phone", "Phone"],
    ["sms", "SMS"],
    ["home_visit", "Home visit"],
    ["clinic_visit", "Clinic visit"],
    ["next_of_kin", "Through next of kin"],
  ],
  yes_no_unknown: [
    ["yes", "Yes"],
    ["no", "No"],
    ["unknown", "Unknown"],
  ],
  action_needed: [
    ["none", "None"],
    ["book_fitting_adjustment", "Book fitting adjustment"],
    ["book_repair", "Book repair"],
    ["home_visit", "Home visit"],
    ["escalate_clinical", "Escalate clinical"],
  ],
};

// The clinical observations (spec section 2, Tab 2): what a follow-up is
// for, because poor socket fit and damaged parts are what make patients stop
// using their prosthesis (spec section 1). In the order they are asked:
//   field    the Followups tab column
//   label    the dropdown's label (also used in the history)
//   choices  which CHOICES list holds its values
//   blank    the first, empty option: nothing observed, so nothing is saved
const CLINICAL_FIELDS = [
  {
    field: "socket_fit_ok",
    label: "Socket fit OK",
    choices: "yes_no_unknown",
    blank: "Not observed",
  },
  {
    field: "device_in_use",
    label: "Device in use",
    choices: "yes_no_unknown",
    blank: "Not observed",
  },
  {
    field: "pain_reported",
    label: "Pain reported",
    choices: "yes_no_unknown",
    blank: "Not observed",
  },
  {
    field: "skin_damage_reported",
    label: "Skin damage",
    choices: "yes_no_unknown",
    blank: "Not observed",
  },
  {
    field: "action_needed",
    label: "Action needed",
    choices: "action_needed",
    blank: "No action chosen",
  },
];

// The contact results where someone was spoken to, so there is something to
// observe: Reached ("yes") and Partly reached ("partial"). For any other
// result (no answer, or not contacted yet) the clinical observations hide,
// and any answers chosen are cleared.
const CLINICAL_RESULTS = ["yes", "partial"];

// Every Patients tab column the page shows. type decides how the value is
// shown and which kind of box Edit opens:
//   text, phone, number (km), url, date (a calendar day), choice (a dropdown),
//   timestamp and readonly (filled in by the server, no Edit button).
// required fields cannot be emptied (the server checks this too).
const FIELDS = {
  full_name: { label: "Full name", type: "text", required: true },
  status: { label: "Status", type: "choice", required: true },
  primary_phone: { label: "Primary phone", type: "phone", required: true },
  next_of_kin_name: { label: "Next of kin", type: "text" },
  next_of_kin_phone: { label: "Next of kin phone", type: "phone" },
  date_of_birth: { label: "Date of birth", type: "date" },
  gender: { label: "Gender", type: "choice" },
  alternate_phone: { label: "Alternate phone", type: "phone" },
  physical_address: { label: "Physical address", type: "text" },
  nearest_clinic: { label: "Nearest clinic", type: "text" },
  distance_to_clinic_km: { label: "Distance to clinic", type: "number" },
  assigned_practitioner: { label: "Assigned practitioner", type: "text" },
  amputation_date: { label: "Amputation date", type: "date" },
  amputation_level: { label: "Amputation level", type: "choice" },
  amputation_cause: { label: "Amputation cause", type: "choice" },
  assessment_date: { label: "Assessment date", type: "date" },
  fitting_date: { label: "Fitting date", type: "date" },
  consent_signed: { label: "Consent signed", type: "choice" },
  consent_signed_date: { label: "Consent signed on", type: "date" },
  consent_document_link: { label: "Consent document", type: "url" },
  created_at: { label: "Added on", type: "timestamp" },
  created_by: { label: "Added by", type: "readonly" },
  updated_at: { label: "Last changed", type: "timestamp" },
  patient_id: { label: "Record ID", type: "readonly" },
};

// The fields under the name on the summary card.
const SUMMARY_CONTACT_FIELDS = ["primary_phone", "next_of_kin_name", "next_of_kin_phone"];

// The patient details section, in groups. Together with the summary card
// (name, status, phone and next of kin) this shows all 24 columns.
const DETAIL_GROUPS = [
  {
    title: "Personal",
    fields: ["date_of_birth", "gender", "alternate_phone", "physical_address"],
  },
  { title: "Care", fields: ["nearest_clinic", "distance_to_clinic_km", "assigned_practitioner"] },
  {
    title: "Amputation and fitting",
    fields: [
      "amputation_date",
      "amputation_level",
      "amputation_cause",
      "assessment_date",
      "fitting_date",
    ],
  },
  { title: "Consent", fields: ["consent_signed", "consent_signed_date", "consent_document_link"] },
  { title: "Record", fields: ["created_at", "created_by", "updated_at", "patient_id"] },
];

// The coloured badge for each patient status. The class names match the
// .badge-... rules in style.css.
const PATIENT_STATUS_BADGES = {
  active: { label: "Active", className: "badge-active" },
  inactive: { label: "Inactive", className: "badge-inactive" },
  lost_to_follow_up: { label: "Lost to follow-up", className: "badge-lost" },
  deceased: { label: "Deceased", className: "badge-deceased" },
};

// The badge for each follow-up in the history. A logged call shows how it
// went. A follow-up with no call logged on it shows where its check-in
// stands (see plannedState): Done when another row for the same check-in
// reached the patient, Critical or Overdue when it is late, else Planned.
const CONTACT_BADGES = {
  yes: { label: "Reached", className: "badge-reached" },
  partial: { label: "Partly reached", className: "badge-partly" },
  no: { label: "No answer", className: "badge-no-answer" },
  done: { label: "Done", className: "badge-reached" },
  critical: { label: "Critical", className: "badge-critical" },
  overdue: { label: "Overdue", className: "badge-overdue" },
  planned: { label: "Planned", className: "badge-planned" },
};

// The Add follow-up form warns about a planned follow-up of the same type
// whose date is this many days or fewer from the new one, either way.
const DUPLICATE_WINDOW_DAYS = 7;

// How long a newly added follow-up stays highlighted in the history.
const NEW_ITEM_HIGHLIGHT_MS = 2500;

// The patient being shown, as getPatient sent it (with its "followups"
// list), or null when nothing is loaded.
let patient = null;

// The signed-in staff member's email, as getPatient reported it. A call
// saved from this page is shown as logged by them until the record reloads.
let signedInEmail = "";

// The id from the page address, or "" when there is none.
const patientId = readPatientId();

// The field being edited, or null. Only one at a time. Its fields:
//   field     the column name, for example "date_of_birth"
//   element   the editor's own box
//   read()    returns { value } or { error } from what was typed
//   saving    true while the change is being sent
let editing = null;

// True while a new follow-up is being sent, so a second press does nothing.
let addingFollowup = false;

// The planned follow-up the form's "There's already a Planned ..." question
// is about, or null when that question is not showing.
let duplicateMatch = null;

// The box each field is drawn in, by column name, for example
// fieldContainers.get("date_of_birth"). Filled by renderPatient().
const fieldContainers = new Map();

// The form's scheduled date field (see makeDateField). Set at start up.
let scheduledDateField = null;

// The form's clinical observations (see makeClinicalSection). Set at start up.
let formClinical = null;

// The follow-up being edited in the history, or null. Only one at a time.
// Its fields:
//   followup  the follow-up as it was when the panel opened
//   initial   what each box showed when the panel opened, by column name
//   element   the panel, inside the follow-up's history item
//   button    the follow-up's Edit button, hidden meanwhile
//   result, method, notes   the panel's contact result, method and notes boxes
//   clinical  the panel's clinical observations
//   save, cancel  its two buttons
//   saving    true while the change is being sent
let followupEditor = null;

// ---------------------------------------------------------------------------
// 2. Start up
// ---------------------------------------------------------------------------
setUpFollowupForm();
// A tap anywhere else closes an info tip (the "i" beside a Critical badge).
document.addEventListener("click", (event) => hideInfoTipsOutside(event.target));
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  // Escape closes an open info tip first, and only that.
  if (hideShownInfoTips()) return;
  // Then the follow-up edit panel, when focus is inside it; else the open
  // field editor.
  if (followupEditor && followupEditor.element.contains(document.activeElement)) {
    closeFollowupEditor(true);
    return;
  }
  if (editing && !editing.saving) closeEditor(true);
});
startPage({ viewId: "patient-record", load: loadPatient, clear: clearPatient });

/** The patient_id from the address (?id=...), trimmed, or "". */
function readPatientId() {
  try {
    return (new URLSearchParams(window.location.search).get("id") || "").trim();
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// 3. Load and show the patient
// ---------------------------------------------------------------------------
async function loadPatient() {
  if (!patientId) {
    showError("No patient was chosen. Go back to the dashboard and press a patient's name.", false);
    return;
  }
  showLoading("Loading the patient's record...");
  try {
    const data = await postToServer({ action: "getPatient", patient_id: patientId });
    signedInEmail = data.signed_in_as || "";
    renderPatient(data.patient);
    showAccount(data.signed_in_as);
    showState("ready");
  } catch (err) {
    if (err.code === "not_found") {
      showError(
        "This patient is not on the Patients tab. They may have been removed. Go back to " +
          "the dashboard and choose them again.",
        false
      );
    } else {
      showLoadError(err);
    }
  }
}

/** Removes every patient detail from the page (startPage calls this on sign out). */
function clearPatient() {
  patient = null;
  editing = null;
  followupEditor = null;
  document.getElementById("patient-name").textContent = "";
  fieldContainers.forEach((container, field) => {
    if (field === "full_name") {
      const button = container.querySelector(".edit-button");
      if (button) button.remove();
    } else {
      container.replaceChildren();
    }
  });
  fieldContainers.clear();
  document.getElementById("summary-contacts").replaceChildren();
  document.getElementById("details-grid").replaceChildren();
  document.getElementById("timeline").replaceChildren();
  document.getElementById("no-upcoming-banner").hidden = true;
  resetFollowupForm();
  document.getElementById("last-updated").textContent = "Not loaded yet";
}

/** Puts one patient's summary, details and history on the page. */
function renderPatient(data) {
  patient = data;
  patient.followups = data.followups || [];
  editing = null;

  // The summary card: the name (the page's heading), the status badge, and
  // who to phone.
  fieldContainers.clear();
  fieldContainers.set("full_name", document.getElementById("summary-name"));
  fieldContainers.set("status", document.getElementById("summary-status"));
  const contacts = document.getElementById("summary-contacts");
  contacts.replaceChildren();
  SUMMARY_CONTACT_FIELDS.forEach((field) => {
    const container = document.createElement("div");
    container.className = "field";
    container.dataset.field = field;
    contacts.appendChild(container);
    fieldContainers.set(field, container);
  });

  const grid = document.getElementById("details-grid");
  grid.replaceChildren();
  DETAIL_GROUPS.forEach((group) => {
    const section = document.createElement("section");
    section.className = "detail-group";
    const heading = document.createElement("h3");
    heading.className = "detail-group-title";
    heading.textContent = group.title;
    const list = document.createElement("dl");
    list.className = "field-list";
    group.fields.forEach((field) => {
      const container = document.createElement("div");
      container.className = "field";
      container.dataset.field = field;
      list.appendChild(container);
      fieldContainers.set(field, container);
    });
    section.append(heading, list);
    grid.appendChild(section);
  });

  renderAllFields();
  renderTimeline();
  document.getElementById("last-updated").textContent =
    "Last updated: " + formatTimestamp(new Date());
}

/** Draws every field into its box: after loading, and again after a save. */
function renderAllFields() {
  fieldContainers.forEach((container, field) => {
    if (field === "full_name") {
      // The name is the page's heading. It stays the heading while it is
      // being edited; the editor opens just under it.
      document.getElementById("patient-name").textContent = patient.full_name;
      const old = container.querySelector(".edit-button");
      if (old) old.remove();
      container.appendChild(makeEditButton("full_name", "Edit name"));
    } else if (field === "status") {
      container.replaceChildren(
        makePatientStatusBadge(patient.status),
        makeEditButton("status", "Change status")
      );
    } else {
      renderField(container, field);
    }
  });
  updateUpcomingBanner(); // a status change can show or hide it
}

/**
 * Draws one field as a label and its value, plus an Edit button for the
 * fields staff may change. container is the field's box (a .field div).
 */
function renderField(container, field) {
  const info = FIELDS[field];
  const label = document.createElement("dt");
  label.className = "field-label";
  label.textContent = info.label;
  const value = document.createElement("dd");
  value.className = "field-body";
  const shown = document.createElement("span");
  shown.className = "field-value";
  shown.appendChild(displayValue(field, patient[field]));
  value.appendChild(shown);
  if (isEditable(field)) value.appendChild(makeEditButton(field));
  container.replaceChildren(label, value);
}

/** True for the fields staff may change (not the ones the server fills in). */
function isEditable(field) {
  const type = FIELDS[field].type;
  return type !== "timestamp" && type !== "readonly";
}

/** A field's value as it is shown on the page, as an element or text node. */
function displayValue(field, raw) {
  const type = FIELDS[field].type;
  const blank = raw === "" || raw === null || raw === undefined;
  if (blank) {
    const empty = document.createElement("span");
    empty.className = "not-recorded";
    empty.textContent = "Not recorded";
    return empty;
  }
  const text = String(raw);
  if (type === "phone") return makePhoneLink(text);
  if (type === "date") return document.createTextNode(formatDate(text));
  if (type === "timestamp") {
    const moment = new Date(text);
    return document.createTextNode(isNaN(moment.getTime()) ? text : formatTimestamp(moment));
  }
  if (type === "number") return document.createTextNode(text + " km");
  if (type === "choice") return document.createTextNode(choiceLabel(field, text));
  if (type === "url" && /^https:\/\//i.test(text)) {
    const link = document.createElement("a");
    link.href = text;
    link.target = "_blank";
    link.rel = "noopener noreferrer"; // the opened page cannot reach back into this one
    link.textContent = "Open document";
    return link;
  }
  return document.createTextNode(text);
}

/** The label for a dropdown value, or the value itself if it is not on the list. */
function choiceLabel(field, value) {
  const match = (CHOICES[field] || []).find((choice) => choice[0] === value);
  return match ? match[1] : value;
}

/** The coloured badge beside the name, for example "Active" in Eucalyptus. */
function makePatientStatusBadge(status) {
  const badge = document.createElement("span");
  const style = PATIENT_STATUS_BADGES[status] || {
    label: status || "No status",
    className: "badge-inactive",
  };
  badge.className = "badge badge-large " + style.className;
  badge.textContent = style.label;
  // Screen readers read "Status: Active", not just "Active".
  badge.setAttribute("role", "img");
  badge.setAttribute("aria-label", "Status: " + style.label);
  return badge;
}

// ---------------------------------------------------------------------------
// 4. Editing one field
// ---------------------------------------------------------------------------
// Edit swaps the value for a box, with Save and Cancel under it:
//
//   Date of birth   [02/04/1961] [Pick date]
//                   [Save] [Cancel]
//
// Save (or Enter) checks what was typed, then sends only that field. Cancel
// (or Escape) puts the value back. Keyboard focus goes into the box when it
// opens, and back to the Edit button when it closes.

/**
 * The Edit button for one field. Its spoken name says which field, for
 * example "Edit date of birth". label replaces the visible "Edit" (and then
 * is the spoken name too), for example "Change status".
 */
function makeEditButton(field, label) {
  const button = makeActionButton(label || "Edit", "edit-button");
  button.setAttribute("aria-label", label || "Edit " + FIELDS[field].label.toLowerCase());
  button.addEventListener("click", () => openEditor(field));
  return button;
}

/** Opens the editor for one field, closing any other one first. */
function openEditor(field) {
  if (editing && editing.saving) return;
  closeEditor(false);
  const container = fieldContainers.get(field);

  const info = FIELDS[field];
  const editor = document.createElement("div");
  editor.className = "field-editor";
  editor.setAttribute("role", "group");
  editor.setAttribute("aria-label", "Edit " + info.label.toLowerCase());

  const inputId = "edit-" + field;
  const errorId = inputId + "-error";
  const label = document.createElement("label");
  label.className = "field-editor-label";
  label.htmlFor = inputId;
  label.textContent = info.label;

  const control = makeEditorControl(field, inputId, errorId);
  const error = document.createElement("p");
  error.className = "field-error";
  error.id = errorId;
  error.hidden = true;

  const save = makeActionButton("Save", "editor-save button-primary");
  const cancel = makeActionButton("Cancel", "editor-cancel");
  const buttons = document.createElement("div");
  buttons.className = "editor-buttons";
  buttons.append(save, cancel);
  save.addEventListener("click", () => saveEdit());
  cancel.addEventListener("click", () => closeEditor(true));

  editor.append(label, control.element, error, buttons);
  editor.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target === control.input && !event.repeat) {
      event.preventDefault();
      saveEdit();
    }
  });

  // Most fields hide their value while the editor is open. The name and
  // status have no .field-body, so their heading and badge stay in view.
  const body = container.querySelector(".field-body");
  if (body) body.hidden = true;
  container.appendChild(editor);
  container.classList.add("is-editing");
  editing = { field, container, element: editor, control, error, save, cancel, saving: false };
  control.input.focus();
}

/**
 * Builds the box for one field, filled with its current value. Returns
 * { element, input, read } where read() gives { value } (what to send) or
 * { error } (a message to show under the box).
 */
function makeEditorControl(field, inputId, errorId) {
  const info = FIELDS[field];
  const current = patient[field] === undefined || patient[field] === null ? "" : patient[field];

  if (info.type === "date") {
    const dateField = makeDateField(inputId, errorId, String(current));
    return { element: dateField.element, input: dateField.input, read: dateField.read };
  }

  if (info.type === "choice") {
    const select = document.createElement("select");
    select.className = "input";
    select.id = inputId;
    select.setAttribute("aria-describedby", errorId);
    fillSelect(select, CHOICES[field], info.required ? null : "Not recorded");
    select.value = String(current);
    return { element: select, input: select, read: () => ({ value: select.value }) };
  }

  const input = document.createElement("input");
  input.className = "input";
  input.id = inputId;
  input.setAttribute("aria-describedby", errorId);
  input.autocomplete = "off";
  input.value = String(current);
  if (info.type === "phone") {
    // A text box, not a number box, so a leading 0 is never dropped.
    input.type = "tel";
    input.inputMode = "tel";
  } else if (info.type === "number") {
    input.type = "text";
    input.inputMode = "decimal";
  } else if (info.type === "url") {
    input.type = "url";
    input.placeholder = "https://";
  } else {
    input.type = "text";
    input.maxLength = 200;
  }
  return { element: input, input, read: () => checkTyped(field, input.value) };
}

/**
 * Checks what was typed into a text, phone, number or link box. Returns
 * { value } or { error }. The server checks again; these checks just give a
 * clear message before anything is sent.
 */
function checkTyped(field, typed) {
  const info = FIELDS[field];
  const value = typed.trim();
  if (value === "") {
    return info.required ? { error: info.label + " cannot be left empty." } : { value: "" };
  }
  if (info.type === "phone") {
    // Digits and spaces, optionally starting with +, at least 9 digits.
    const digits = value.replace(/\D/g, "");
    if (!/^\+?[\d ]+$/.test(value) || digits.length < 9 || digits.length > 15) {
      return { error: "Type a phone number of 9 to 15 digits, for example 082 123 4567." };
    }
  }
  if (info.type === "number") {
    const km = Number(value.replace(",", "."));
    if (!isFinite(km) || km <= 0) {
      return { error: "Type the distance in kilometres, above 0, for example 12.5." };
    }
    return { value: km };
  }
  if (info.type === "url" && !/^https:\/\/\S+$/i.test(value)) {
    return { error: "Paste the full link, starting with https://" };
  }
  return { value };
}

/** Closes the editor without saving. With returnFocus, focus goes back to its Edit button. */
function closeEditor(returnFocus) {
  if (!editing) return;
  const { field, container, element } = editing;
  editing = null;
  element.remove();
  container.classList.remove("is-editing");
  const body = container.querySelector(".field-body");
  if (body) body.hidden = false;
  if (returnFocus) focusEditButton(field);
}

/** Puts keyboard focus on a field's Edit button, wherever it is now. */
function focusEditButton(field) {
  const container = fieldContainers.get(field);
  const button = container && container.querySelector(".edit-button");
  if (button) button.focus();
}

/**
 * Saves the open editor's field through the updatePatient action. While it
 * is sending, Save and Cancel are disabled and Save shows a spinner. If it
 * fails, the reason shows under the box and the box stays open with what
 * was typed, so the person can fix it and press Save again.
 */
async function saveEdit() {
  const state = editing;
  if (!state || state.saving) return;
  const { field, control } = state;
  const result = control.read();
  if (result.error) {
    showFieldError(state, result.error);
    return;
  }
  showFieldError(state, "");

  state.saving = true;
  setBusy([state.save, state.cancel], state.save, true);
  const changes = {};
  changes[field] = result.value;
  let answer;
  try {
    answer = await postToServer({
      action: "updatePatient",
      patient_id: patient.patient_id,
      changes,
    });
  } catch (err) {
    state.saving = false;
    setBusy([state.save, state.cancel], state.save, false);
    if (err.code === "auth_required" || err.code === "not_allowed") {
      showLoadError(err);
      return;
    }
    showFieldError(state, err.serverMessage || err.message);
    showToast("Not saved: " + (err.serverMessage || err.message), "error");
    control.input.focus();
    return;
  }

  state.saving = false;
  editing = null;
  const label = FIELDS[field].label;
  if (answer.changed_fields && answer.changed_fields.length === 0) {
    showToast("Nothing changed: " + label + " already had that value.", "success");
  } else {
    showToast("Saved: " + label + ".", "success");
  }
  // Show what the server now holds, including the new "Last changed" time.
  const followups = patient.followups;
  patient = Object.assign({}, patient, answer.patient, { followups });
  renderAllFields();
  focusEditButton(field);
}

/** Shows a message under the editor's box, or hides it for "". */
function showFieldError(state, message) {
  state.error.textContent = message;
  state.error.hidden = !message;
  if (message) {
    state.control.input.setAttribute("aria-invalid", "true");
  } else {
    state.control.input.removeAttribute("aria-invalid");
  }
}

// ---------------------------------------------------------------------------
// 5. Date fields: dd/mm/yyyy, typed or picked
// ---------------------------------------------------------------------------
// A browser's own date box shows dates in the computer's own order, which on
// many South African computers is yyyy/mm/dd. So the page uses a plain text
// box that always reads dd/mm/yyyy, with a "Pick date" button that opens the
// browser's calendar. Picking a day fills the text box. The value sent to
// the server is always YYYY-MM-DD.

/**
 * Builds a date field: a dd/mm/yyyy text box, a "Pick date" button and the
 * browser's calendar, hidden behind the button. Returns
 * { element, input, set(iso), read() } where read() gives
 * { value: "YYYY-MM-DD" or "" } or { error }.
 */
function makeDateField(inputId, errorId, isoValue) {
  const wrapper = document.createElement("div");
  wrapper.className = "date-field";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "input date-text";
  input.id = inputId;
  input.inputMode = "numeric";
  input.placeholder = "dd/mm/yyyy";
  input.autocomplete = "off";
  input.setAttribute("aria-describedby", errorId);
  const pick = makeActionButton("Pick date", "date-pick-button");
  pick.setAttribute("aria-label", "Pick date from a calendar");
  // The calendar box is not for typing or tabbing to: the text box is.
  const native = document.createElement("input");
  native.type = "date";
  native.className = "date-native";
  native.tabIndex = -1;
  native.setAttribute("aria-hidden", "true");
  wrapper.append(input, pick, native);

  pick.addEventListener("click", () => {
    native.value = parseDayMonthYear(input.value) || todayInSouthAfrica();
    // showPicker() opens the browser's calendar. Older browsers lack it, so
    // the text box is then the way in.
    if (typeof native.showPicker === "function") {
      try {
        native.showPicker();
        return;
      } catch {
        // Falls through to the text box.
      }
    }
    input.focus();
  });
  native.addEventListener("change", () => {
    if (native.value) input.value = isoToDayMonthYear(native.value);
    input.focus();
  });

  const field = {
    element: wrapper,
    input,
    set: (iso) => {
      input.value = iso ? isoToDayMonthYear(iso) : "";
    },
    read: () => {
      const typed = input.value.trim();
      if (typed === "") return { value: "" };
      const iso = parseDayMonthYear(typed);
      if (!iso) return { error: "Type the date as dd/mm/yyyy, for example 18/12/2026." };
      return { value: iso };
    },
  };
  field.set(isoValue);
  return field;
}

/** "2026-12-18" becomes "18/12/2026". */
function isoToDayMonthYear(iso) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
  return match ? match[3] + "/" + match[2] + "/" + match[1] : "";
}

/**
 * "18/12/2026" (or 18-12-2026, 18.12.2026, 8/1/2026) becomes "2026-12-18".
 * Returns "" for anything that is not a real calendar day, for example
 * 31/02/2026, so a typing mistake is caught here and not saved.
 */
function parseDayMonthYear(text) {
  const match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(String(text).trim());
  if (!match) return "";
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return "";
  }
  return year + "-" + String(month).padStart(2, "0") + "-" + String(day).padStart(2, "0");
}

// ---------------------------------------------------------------------------
// 6. Follow-up history
// ---------------------------------------------------------------------------
/** Rebuilds the history list, newest scheduled date first. */
function renderTimeline(newFollowupId) {
  const list = document.getElementById("timeline");
  list.replaceChildren();
  // Rebuilding the list removes any open edit panel. A save still running
  // from it keeps its own copy and finishes by itself.
  followupEditor = null;
  const followups = patient.followups;
  updateUpcomingBanner();
  document.getElementById("no-followups-message").hidden = followups.length > 0;
  list.hidden = followups.length === 0;
  followups.forEach((followup) => {
    const item = makeTimelineItem(followup);
    if (newFollowupId && followup.followup_id === newFollowupId) {
      item.classList.add("is-new");
      setTimeout(() => item.classList.remove("is-new"), NEW_ITEM_HIGHLIGHT_MS);
    }
    list.appendChild(item);
  });
}

/** One follow-up in the history: date, type and result, then the details of the contact. */
function makeTimelineItem(followup) {
  const item = document.createElement("li");
  item.className = "timeline-item";

  const top = document.createElement("div");
  top.className = "timeline-top";
  const when = document.createElement("p");
  when.className = "timeline-date";
  when.textContent = formatDate(followup.scheduled_date) || "No date";
  const type = document.createElement("p");
  type.className = "timeline-type";
  type.textContent = choiceLabel("followup_type", followup.followup_type);
  const heading = document.createElement("div");
  heading.className = "timeline-heading";
  heading.append(when, type);
  const state = isLogged(followup) ? null : plannedState(followup);
  top.append(heading, makeContactBadge(followup, state));
  item.appendChild(top);

  if (state) {
    const note = document.createElement("p");
    note.className = "timeline-planned";
    note.textContent = describePlannedState(state);
    item.appendChild(note);
  } else {
    const details = document.createElement("dl");
    details.className = "timeline-details";
    [
      ["Contact attempted", formatDate(followup.contact_attempted_date)],
      ["Contact method", choiceLabel("contact_method", followup.contact_method)],
    ]
      .concat(
        CLINICAL_FIELDS.map(({ field, label, choices }) => [
          label,
          choiceLabel(choices, followup[field]),
        ])
      )
      .forEach(([label, value]) => details.appendChild(makeDetailPair(label, value)));
    item.appendChild(details);
  }

  if (followup.notes_free_text) {
    const notes = document.createElement("p");
    notes.className = "timeline-notes";
    notes.textContent = followup.notes_free_text;
    item.appendChild(notes);
  }
  // A row added on this page before the server answered has no id yet, and
  // cannot be edited until it has one.
  if (followup.followup_id) item.appendChild(makeFollowupEditButton(followup));
  return item;
}

/** One label and value inside a follow-up's details. */
function makeDetailPair(label, value) {
  const pair = document.createElement("div");
  pair.className = "timeline-pair";
  const term = document.createElement("dt");
  term.textContent = label;
  const detail = document.createElement("dd");
  if (value) {
    detail.textContent = value;
  } else {
    detail.className = "not-recorded";
    detail.textContent = "Not recorded";
  }
  pair.append(term, detail);
  return pair;
}

/**
 * The badge for a follow-up: how its call went, or, when no call is logged
 * on it, where its check-in stands (state, from plannedState). A Critical
 * badge comes with an info tip saying what critical means.
 */
function makeContactBadge(followup, state) {
  const style =
    (state ? CONTACT_BADGES[state.kind] : CONTACT_BADGES[followup.contact_successful]) ||
    CONTACT_BADGES.planned;
  const badge = document.createElement("span");
  badge.className = "badge " + style.className;
  badge.textContent = style.label;
  badge.setAttribute("role", "img");
  badge.setAttribute("aria-label", "Contact status: " + style.label);
  return state && state.kind === "critical" ? makeCriticalBadge(badge) : badge;
}

/** True when a call is logged on this follow-up row (any result, or just its date). */
function isLogged(followup) {
  return Boolean(followup.contact_successful || followup.contact_attempted_date);
}

/**
 * Which check-in a follow-up belongs to: its type and scheduled date. Rows
 * with the same patient, type and date are one check-in, the same way the
 * dashboard groups them (every row here is this patient's).
 */
function checkInKey(followup) {
  return String(followup.followup_type || "").toLowerCase() + "|" + followup.scheduled_date;
}

/** The check-ins where some row reached the patient (contact_successful "yes"). */
function reachedCheckIns() {
  const keys = new Set();
  patient.followups.forEach((followup) => {
    if (followup.contact_successful === "yes") keys.add(checkInKey(followup));
  });
  return keys;
}

/**
 * Where a follow-up with no call logged on it stands, as { kind, daysLate }:
 *   done      another row for the same check-in reached the patient
 *   critical  more than CRITICAL_AFTER_DAYS (21) days past its date
 *   overdue   more than OVERDUE_AFTER_DAYS (7) days past its date
 *   planned   anything else: 7 days late or less, or not due yet
 * The numbers are the dashboard's (see shared.js), so a follow-up that is
 * Critical on the dashboard is Critical here too. A "No answer" or "Partly
 * reached" row does not close the check-in, as on the dashboard.
 */
function plannedState(followup) {
  if (reachedCheckIns().has(checkInKey(followup))) return { kind: "done", daysLate: null };
  const daysLate = daysBetween(followup.scheduled_date, todayInSouthAfrica());
  if (daysLate !== null && daysLate > CRITICAL_AFTER_DAYS) return { kind: "critical", daysLate };
  if (daysLate !== null && daysLate > OVERDUE_AFTER_DAYS) return { kind: "overdue", daysLate };
  return { kind: "planned", daysLate };
}

/** The line under a follow-up with no call logged on it. */
function describePlannedState(state) {
  if (state.kind === "done") {
    return "No call logged on this row. The patient was reached for this check-in.";
  }
  if (state.kind === "planned") return "Planned. No contact logged yet.";
  return "No contact logged yet. " + plural(state.daysLate, "day") + " late.";
}

/**
 * True when an active patient has nothing ahead: no follow-up dated today or
 * later that has not already reached them. Patients past their Year 1
 * check-in end up here, so a clinician can add one on purpose instead of
 * the patient being lost.
 */
function needsUpcomingFollowup() {
  if (String(patient.status || "").toLowerCase() !== "active") return false;
  const today = todayInSouthAfrica();
  // "YYYY-MM-DD" text sorts in date order, so >= compares the days.
  return !patient.followups.some(
    (followup) => followup.scheduled_date >= today && followup.contact_successful !== "yes"
  );
}

/**
 * Shows the Sunshine "No upcoming follow-ups scheduled" banner while
 * needsUpcomingFollowup() is true. It has no close button on purpose: it
 * shows on every visit until a follow-up is added or the status changes.
 */
function updateUpcomingBanner() {
  document.getElementById("no-upcoming-banner").hidden = !patient || !needsUpcomingFollowup();
}

/**
 * Sorts follow-ups newest scheduled date first, the same way getPatient does
 * in backend/Code.gs: the same scheduled date puts the latest call first,
 * and rows with no date go last. The dates are "YYYY-MM-DD" text, where
 * text order is date order.
 */
function sortFollowupsNewestFirst(followups) {
  const keys = ["scheduled_date", "contact_attempted_date", "completed_at"];
  followups.sort((a, b) => {
    for (const key of keys) {
      const x = String(a[key] || "");
      const y = String(b[key] || "");
      if (x !== y) {
        if (x === "") return 1;
        if (y === "") return -1;
        return x < y ? 1 : -1;
      }
    }
    return 0;
  });
}

// ---------------------------------------------------------------------------
// 6a. Clinical observations
// ---------------------------------------------------------------------------
/**
 * Builds the "Clinical observations (optional)" group: five labelled
 * dropdowns, one for each of CLINICAL_FIELDS. The Add a follow-up form and
 * the history's edit panel each have one. prefix keeps each dropdown's id
 * unique, so its label always finds it. Returns:
 *   element        the group, to put on the page (it starts hidden)
 *   selects        the dropdowns, by column name
 *   show(on)       shows or hides the group; hiding also clears every answer,
 *                  so nothing chosen and then hidden is ever saved
 *   set(followup)  fills the dropdowns from a saved follow-up
 *   values()       the answers chosen, by column name, leaving out every
 *                  dropdown still on "Not observed" or "No action chosen";
 *                  {} while the group is hidden
 *   setDisabled(on)  stops or allows changes while a save is running
 */
function makeClinicalSection(prefix) {
  // A fieldset with a legend: a screen reader reads "Clinical observations"
  // with each dropdown's own label, so the five are heard as one group.
  const element = document.createElement("fieldset");
  element.className = "clinical-section";
  const legend = document.createElement("legend");
  legend.className = "clinical-title";
  legend.textContent = "Clinical observations (optional)";
  const grid = document.createElement("div");
  grid.className = "form-grid clinical-grid";

  const selects = new Map();
  CLINICAL_FIELDS.forEach(({ field, label, choices, blank }) => {
    const wrapper = document.createElement("div");
    wrapper.className = "form-field";
    const select = document.createElement("select");
    select.className = "input";
    select.id = prefix + "-" + field.replace(/_/g, "-");
    fillSelect(select, CHOICES[choices], blank);
    const labelElement = document.createElement("label");
    labelElement.htmlFor = select.id;
    labelElement.textContent = label;
    wrapper.append(labelElement, select);
    grid.appendChild(wrapper);
    selects.set(field, select);
  });
  element.append(legend, grid);
  element.hidden = true;

  function clear() {
    selects.forEach((select) => {
      select.value = "";
    });
  }

  return {
    element,
    selects,
    show(on) {
      element.hidden = !on;
      if (!on) clear();
    },
    set(followup) {
      CLINICAL_FIELDS.forEach(({ field, choices }) => {
        const value = followup[field] || "";
        const known = CHOICES[choices].some(([choice]) => choice === value);
        selects.get(field).value = known ? value : "";
      });
    },
    values() {
      const values = {};
      if (element.hidden) return values;
      selects.forEach((select, field) => {
        if (select.value) values[field] = select.value;
      });
      return values;
    },
    setDisabled(on) {
      selects.forEach((select) => {
        select.disabled = on;
      });
    },
  };
}

// ---------------------------------------------------------------------------
// 6b. Editing a follow-up in the history
// ---------------------------------------------------------------------------
// Each follow-up in the history has an Edit button. It opens a panel inside
// that item with how the contact went, the method, the clinical
// observations and the notes, filled in with what is saved, plus Save and
// Cancel. Save sends only what changed, through the updateFollowup action,
// whose Audit Log row names the changed fields, never their values. This is
// how a nurse adds observations she did not record at the time of the call
// (for example a call logged from the dashboard), or corrects a wrong one.

// Gives each edit panel its own ids. Only one is open at a time, but a panel
// that is closing can still be on the page for a moment.
let followupEditorCount = 0;

/** Words that say which follow-up is meant, for example "Week 2 on 15 Sep 2026". */
function describeFollowup(followup) {
  return (
    choiceLabel("followup_type", followup.followup_type) +
    " on " +
    (formatDate(followup.scheduled_date) || "no date")
  );
}

/** The Edit button at the foot of a follow-up in the history. */
function makeFollowupEditButton(followup) {
  const button = makeActionButton("Edit", "followup-edit-button");
  button.setAttribute("aria-label", "Edit follow-up, " + describeFollowup(followup));
  // Lets focus go back to this follow-up's button after the list is rebuilt.
  button.dataset.followupId = followup.followup_id;
  button.addEventListener("click", () => openFollowupEditor(followup, button));
  return button;
}

/**
 * The line at the top of the edit panel saying whose record this is: who
 * had the contact and when. It cannot be edited, here or on the server
 * (see FOLLOWUP_AUTHOR_FIELDS in backend/Code.gs), so a nurse adding notes
 * later sees that she is adding to someone else's record.
 */
function describeLoggedBy(followup) {
  if (!followup.contact_successful) {
    return "Not logged yet. Saving how the contact went logs it under your name.";
  }
  const when = loggedDay(followup);
  const on = when ? " on " + formatDate(when) : "";
  if (followup.completed_by) return "Logged by " + followup.completed_by + on + ".";
  return "Logged" + on + ". Who logged it was not recorded.";
}

/**
 * The day a contact was logged, as YYYY-MM-DD in South Africa: from
 * completed_at (a moment in time), else from contact_attempted_date.
 */
function loggedDay(followup) {
  const moment = followup.completed_at ? new Date(followup.completed_at) : null;
  if (moment && !isNaN(moment.getTime())) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Johannesburg",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(moment);
  }
  return followup.contact_attempted_date || "";
}

/** One labelled box in the edit panel. */
function makeEditorField(id, labelText, control, wide) {
  const wrapper = document.createElement("div");
  wrapper.className = wide ? "form-field form-field-wide" : "form-field";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = labelText;
  control.id = id;
  wrapper.append(label, control);
  return wrapper;
}

/**
 * Opens the edit panel for one follow-up, inside its history item, and
 * closes any other one first. Focus goes to "How did the contact go?".
 */
function openFollowupEditor(followup, button) {
  if (followupEditor && followupEditor.saving) return;
  closeFollowupEditor(false);
  followupEditorCount++;
  const prefix = "edit-" + followupEditorCount;

  const element = document.createElement("div");
  element.className = "followup-editor";
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", "Edit follow-up, " + describeFollowup(followup));

  const result = document.createElement("select");
  result.className = "input";
  fillSelect(result, CHOICES.contact_successful, "Not contacted yet");
  const method = document.createElement("select");
  method.className = "input";
  fillSelect(method, CHOICES.contact_method, "Not recorded");
  const notes = document.createElement("textarea");
  notes.className = "input";
  notes.rows = 3;
  notes.maxLength = 2000;
  const clinical = makeClinicalSection(prefix);

  const grid = document.createElement("div");
  grid.className = "form-grid";
  const clinicalSlot = document.createElement("div");
  clinicalSlot.className = "form-field-wide";
  clinicalSlot.appendChild(clinical.element);
  grid.append(
    makeEditorField(prefix + "-result", "How did the contact go?", result),
    makeEditorField(prefix + "-method", "Contact method", method),
    clinicalSlot,
    makeEditorField(prefix + "-notes", "Notes", notes, true)
  );

  const error = document.createElement("p");
  error.className = "field-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  const save = makeActionButton("Save", "button-primary");
  save.setAttribute("aria-label", "Save follow-up, " + describeFollowup(followup));
  const cancel = makeActionButton("Cancel", "");
  cancel.setAttribute("aria-label", "Cancel, " + describeFollowup(followup));
  const buttons = document.createElement("div");
  buttons.className = "editor-buttons";
  buttons.append(save, cancel);
  const author = document.createElement("p");
  author.className = "followup-editor-author";
  author.textContent = describeLoggedBy(followup);
  element.append(author, grid, error, buttons);

  // Fill in what is saved. A value not on a list (typed into the Sheet by
  // hand) shows as blank rather than being changed on Save.
  const known = (list, value) => (list.some(([choice]) => choice === value) ? value : "");
  result.value = known(CHOICES.contact_successful, followup.contact_successful || "");
  method.value = known(CHOICES.contact_method, followup.contact_method || "");
  notes.value = followup.notes_free_text || "";
  clinical.set(followup);
  clinical.element.hidden = !CLINICAL_RESULTS.includes(result.value);
  // What the panel showed when it opened. Save compares with this, so a
  // value it could not show is never cleared by a save that did not touch it.
  const initial = { contact_successful: result.value, contact_method: method.value };
  initial.notes_free_text = notes.value.trim();
  clinical.selects.forEach((select, field) => {
    initial[field] = select.value;
  });

  // The same rules as the Add a follow-up form: choosing a result fills in
  // Phone when no method is chosen, and shows or hides the observations.
  result.addEventListener("change", () => {
    if (result.value && !method.value) method.value = "phone";
    clinical.show(CLINICAL_RESULTS.includes(result.value));
  });
  save.addEventListener("click", () => saveFollowupEdit());
  cancel.addEventListener("click", () => closeFollowupEditor(true));

  button.hidden = true;
  button.parentNode.appendChild(element); // the Edit button is the item's last part
  followupEditor = {
    followup,
    initial,
    element,
    button,
    result,
    method,
    notes,
    clinical,
    error,
    save,
    cancel,
    saving: false,
  };
  result.focus();
}

/**
 * Closes the edit panel without saving. With returnFocus, keyboard focus
 * goes back to the follow-up's Edit button.
 */
function closeFollowupEditor(returnFocus) {
  if (!followupEditor || followupEditor.saving) return;
  const { element, button } = followupEditor;
  followupEditor = null;
  element.remove();
  button.hidden = false;
  if (returnFocus) button.focus();
}

/**
 * What the edit panel changes, as { column: new value }, leaving out
 * everything that stays the same. Besides the boxes themselves:
 *  - Clinical observations hidden because the result was changed to No
 *    answer or Not contacted yet are cleared, so no observation is left on
 *    a contact that reached nobody. Hidden ones on a row whose result was
 *    not changed are left as they are.
 *  - A result chosen for a follow-up with no contact date gets today's
 *    date, which the server needs for any logged contact (the Add a
 *    follow-up form does the same).
 *  - A result taken back to Not contacted yet also clears the contact date,
 *    so the follow-up shows as planned again.
 */
function followupChanges(state) {
  const before = state.followup;
  const changes = {};
  const put = (field, value) => {
    if (value !== state.initial[field]) changes[field] = value;
  };
  const result = state.result.value;
  put("contact_successful", result);
  put("contact_method", state.method.value);
  put("notes_free_text", state.notes.value.trim());
  const resultChanged = "contact_successful" in changes;
  if (!state.clinical.element.hidden) {
    CLINICAL_FIELDS.forEach(({ field }) => put(field, state.clinical.selects.get(field).value));
  } else if (resultChanged) {
    // Clear whatever is saved, shown in the panel or not.
    CLINICAL_FIELDS.forEach(({ field }) => {
      if (before[field]) changes[field] = "";
    });
  }
  if (result && !before.contact_attempted_date) {
    changes.contact_attempted_date = todayInSouthAfrica();
  } else if (!result && resultChanged && before.contact_attempted_date) {
    changes.contact_attempted_date = "";
  }
  return changes;
}

/**
 * Saves the edit panel through the updateFollowup action. While it is
 * sending, everything in the panel is disabled and Save shows a spinner. If
 * it fails, the reason shows in the panel and it stays open with what was
 * chosen. On success the history is rebuilt with that follow-up highlighted.
 */
async function saveFollowupEdit() {
  const state = followupEditor;
  if (!state || state.saving) return;
  const changes = followupChanges(state);
  if (Object.keys(changes).length === 0) {
    closeFollowupEditor(true);
    showToast("Nothing to save: no changes were made.", "success");
    return;
  }

  const controls = [state.result, state.method, state.notes];
  const setPanelBusy = (busy) => {
    setBusy([state.save, state.cancel], state.save, busy);
    controls.forEach((control) => {
      control.disabled = busy;
    });
    state.clinical.setDisabled(busy);
  };
  state.saving = true;
  setPanelBusy(true);
  state.error.hidden = true;
  let answer;
  try {
    answer = await postToServer({
      action: "updateFollowup",
      followup_id: state.followup.followup_id,
      changes,
    });
  } catch (err) {
    state.saving = false;
    setPanelBusy(false);
    if (err.code === "auth_required" || err.code === "not_allowed") {
      showLoadError(err);
      return;
    }
    const message = "Not saved: " + (err.serverMessage || err.message);
    state.error.textContent = message;
    state.error.hidden = false;
    showToast(message, "error");
    if (state.element.isConnected) state.save.focus();
    return;
  }

  // Show the server's copy of the row (or this page's own, for an older web
  // app that does not send it back), highlighted.
  const id = state.followup.followup_id;
  const saved = answer.followup || Object.assign({}, state.followup, changes);
  patient.followups = patient.followups.map((f) => (f.followup_id === id ? saved : f));
  sortFollowupsNewestFirst(patient.followups);
  renderTimeline(id);
  showToast("Saved: changes to the " + describeFollowup(saved) + ".", "success");
  const button = Array.from(
    document.getElementById("timeline").querySelectorAll(".followup-edit-button")
  ).find((b) => b.dataset.followupId === id);
  if (button) button.focus();
}

// ---------------------------------------------------------------------------
// 7. Adding a follow-up
// ---------------------------------------------------------------------------
/** Fills the form's dropdowns and wires its buttons. Runs once at start up. */
function setUpFollowupForm() {
  scheduledDateField = makeDateField("new-scheduled-date", "new-scheduled-date-error", "");
  document.getElementById("new-scheduled-date-slot").appendChild(scheduledDateField.element);
  fillSelect(document.getElementById("new-followup-type"), CHOICES.followup_type, "Choose a type");
  fillSelect(
    document.getElementById("new-contact-successful"),
    CHOICES.contact_successful,
    "Not contacted yet"
  );
  fillSelect(document.getElementById("new-contact-method"), CHOICES.contact_method, "Not recorded");
  formClinical = makeClinicalSection("new");
  document.getElementById("new-clinical-slot").appendChild(formClinical.element);
  // Choosing how the contact went usually means a phone call, so the method
  // fills in as Phone when it is still empty. It can be changed. The result
  // also shows or hides the clinical observations (see CLINICAL_RESULTS).
  document.getElementById("new-contact-successful").addEventListener("change", (event) => {
    const method = document.getElementById("new-contact-method");
    if (event.target.value && !method.value) method.value = "phone";
    formClinical.show(CLINICAL_RESULTS.includes(event.target.value));
  });
  document.getElementById("followup-form").addEventListener("submit", (event) => {
    event.preventDefault(); // stay on this page; the save happens in the background
    saveNewFollowup(false);
  });
  // The question about a planned follow-up is about one date and type, so
  // changing either closes it; the next press checks again.
  scheduledDateField.input.addEventListener("input", hideDuplicatePrompt);
  document.getElementById("new-followup-type").addEventListener("change", hideDuplicatePrompt);
  document
    .getElementById("log-against-button")
    .addEventListener("click", () => logAgainstExisting());
  document.getElementById("add-as-new-button").addEventListener("click", () => {
    saveNewFollowup(true);
  });
  resetFollowupForm();
}

/** Empties the form, with today as the scheduled date. */
function resetFollowupForm() {
  scheduledDateField.set(todayInSouthAfrica());
  document.getElementById("new-followup-type").value = "";
  document.getElementById("new-contact-successful").value = "";
  document.getElementById("new-contact-method").value = "";
  document.getElementById("new-notes").value = "";
  formClinical.show(false);
  showFormError("");
  hideDuplicatePrompt();
  document.getElementById("new-scheduled-date-error").hidden = true;
}

/**
 * Checks the form, then saves it through the addFollowup action. While it
 * is sending, the buttons are disabled and the pressed one shows a spinner,
 * and a second press (or Enter) does nothing, so one press can never save
 * two rows. On success the form empties and the new follow-up shows,
 * highlighted, in the history.
 *
 * Before saving, it looks for a planned follow-up this one would repeat (see
 * findPlannedDuplicate). If there is one, it asks first: "Log against
 * existing" or "Add as new". addAsNew is true when "Add as new" was pressed,
 * which skips that question.
 */
async function saveNewFollowup(addAsNew) {
  if (addingFollowup || !patient) return;
  const entry = readFollowupForm();
  if (!entry) return;

  if (!addAsNew) {
    const match = findPlannedDuplicate(entry.followup_type, entry.scheduled_date);
    if (match) {
      showDuplicatePrompt(match);
      return;
    }
  }

  const followup = {
    patient_id: patient.patient_id,
    scheduled_date: entry.scheduled_date,
    followup_type: entry.followup_type,
  };
  if (entry.contact_method) followup.contact_method = entry.contact_method;
  if (entry.contact_successful) {
    // A logged contact needs the day it happened. The form logs it as today.
    followup.contact_successful = entry.contact_successful;
    followup.contact_attempted_date = todayInSouthAfrica();
  }
  Object.assign(followup, entry.clinical);
  if (entry.notes_free_text) followup.notes_free_text = entry.notes_free_text;

  const button = document.getElementById(addAsNew ? "add-as-new-button" : "add-followup-button");
  const answer = await sendFromForm(button, { action: "addFollowup", followup });
  if (!answer) return;

  // Show the new follow-up straight away, without loading the record again.
  const saved = Object.assign({}, followup, { followup_id: answer.followup_id });
  if (answer.contact_logged) {
    saved.completed_at = new Date().toISOString();
    saved.completed_by = signedInEmail;
  }
  finishFormSave(
    saved,
    answer.contact_logged ? "Saved: the contact was logged." : "Saved: the follow-up is planned."
  );
}

/**
 * Logs the form's call against the planned follow-up the question is about,
 * through the logAgainstFollowup action, instead of adding a second one.
 * The server writes the call into that row, or, if a call was logged on it
 * in the meantime, adds it as a new row for the same check-in.
 */
async function logAgainstExisting() {
  if (addingFollowup || !patient || !duplicateMatch) return;
  const entry = readFollowupForm();
  if (!entry) return;
  if (!entry.contact_successful) {
    showFormError("Choose how the contact went to log it against the existing follow-up.");
    document.getElementById("new-contact-successful").focus();
    return;
  }
  const target = duplicateMatch;
  const contact = Object.assign(
    {
      contact_successful: entry.contact_successful,
      contact_attempted_date: todayInSouthAfrica(),
    },
    entry.clinical
  );
  if (entry.contact_method) contact.contact_method = entry.contact_method;
  if (entry.notes_free_text) contact.notes_free_text = entry.notes_free_text;

  const answer = await sendFromForm(document.getElementById("log-against-button"), {
    action: "logAgainstFollowup",
    followup_id: target.followup_id,
    contact,
  });
  if (!answer) return;

  let saved;
  if (answer.mode === "updated" && answer.followup) {
    // The planned row now holds the call: swap in the server's copy.
    patient.followups = patient.followups.filter((f) => f.followup_id !== target.followup_id);
    saved = answer.followup;
  } else {
    // A call was already on that row, so the server added a new row for
    // the same check-in.
    saved = Object.assign(
      {
        patient_id: patient.patient_id,
        followup_type: target.followup_type,
        scheduled_date: target.scheduled_date,
        completed_at: new Date().toISOString(),
        completed_by: signedInEmail,
      },
      contact,
      { followup_id: answer.followup_id }
    );
  }
  finishFormSave(
    saved,
    "Saved: the call was logged against the " +
      choiceLabel("followup_type", target.followup_type) +
      " on " +
      formatDate(target.scheduled_date) +
      "."
  );
}

/**
 * Reads and checks the form. Returns the values, or null after showing what
 * to fix (a missing or badly typed date, or no type).
 */
function readFollowupForm() {
  const date = scheduledDateField.read();
  const dateError = document.getElementById("new-scheduled-date-error");
  const scheduled = date.error ? "" : date.value;
  dateError.textContent = date.error || (scheduled ? "" : "Choose the scheduled date.");
  dateError.hidden = Boolean(scheduled);
  if (scheduled) {
    scheduledDateField.input.removeAttribute("aria-invalid");
  } else {
    scheduledDateField.input.setAttribute("aria-invalid", "true");
  }
  const type = document.getElementById("new-followup-type").value;
  if (!scheduled || !type) {
    showFormError(scheduled ? "Choose the follow-up type." : "Check the scheduled date.");
    (scheduled ? document.getElementById("new-followup-type") : scheduledDateField.input).focus();
    return null;
  }
  showFormError("");
  return {
    scheduled_date: scheduled,
    followup_type: type,
    contact_successful: document.getElementById("new-contact-successful").value,
    contact_method: document.getElementById("new-contact-method").value,
    notes_free_text: document.getElementById("new-notes").value.trim(),
    // Only the observations actually chosen; empty while the section is hidden.
    clinical: formClinical.values(),
  };
}

/**
 * Sends one save from the form. While it is sending, every form button is
 * disabled and the pressed one shows a spinner. Returns the server's answer,
 * or null after showing why it failed (the form keeps what was typed).
 */
async function sendFromForm(pressedButton, body) {
  const buttons = ["add-followup-button", "log-against-button", "add-as-new-button"].map((id) =>
    document.getElementById(id)
  );
  addingFollowup = true;
  setBusy(buttons, pressedButton, true);
  try {
    return await postToServer(body);
  } catch (err) {
    if (err.code === "auth_required" || err.code === "not_allowed") {
      showLoadError(err);
      return null;
    }
    showFormError("Not saved: " + (err.serverMessage || err.message));
    showToast("Not saved: " + (err.serverMessage || err.message), "error");
    return null;
  } finally {
    addingFollowup = false;
    setBusy(buttons, pressedButton, false);
  }
}

/** After a save from the form: show the row, highlighted, empty the form, say so. */
function finishFormSave(saved, message) {
  patient.followups.push(saved);
  sortFollowupsNewestFirst(patient.followups);
  renderTimeline(saved.followup_id);
  resetFollowupForm();
  showToast(message, "success");
  scheduledDateField.input.focus();
}

/**
 * A planned follow-up the new one would repeat: same type, no call logged on
 * it, its check-in not already reached, and its date within
 * DUPLICATE_WINDOW_DAYS (7) days of the new date, before or after. The
 * closest one wins. Returns null when there is none.
 */
function findPlannedDuplicate(type, scheduledDate) {
  const reached = reachedCheckIns();
  let best = null;
  let bestGap = Infinity;
  patient.followups.forEach((followup) => {
    if (followup.followup_type !== type || isLogged(followup)) return;
    if (reached.has(checkInKey(followup))) return;
    const gap = daysBetween(followup.scheduled_date, scheduledDate);
    if (gap === null || Math.abs(gap) > DUPLICATE_WINDOW_DAYS) return;
    if (Math.abs(gap) < bestGap) {
      best = followup;
      bestGap = Math.abs(gap);
    }
  });
  return best;
}

/** Shows "There's already a Planned ..." with its two buttons, inside the form. */
function showDuplicatePrompt(match) {
  duplicateMatch = match;
  setText(
    "duplicate-prompt-text",
    "There's already a Planned " +
      choiceLabel("followup_type", match.followup_type) +
      " on " +
      formatDate(match.scheduled_date) +
      ". Log this call against that existing follow-up, or add a new one?"
  );
  document.getElementById("duplicate-prompt").hidden = false;
  document.getElementById("log-against-button").focus();
}

function hideDuplicatePrompt() {
  duplicateMatch = null;
  document.getElementById("duplicate-prompt").hidden = true;
}

/** Shows a message above the form's button, or hides it for "". */
function showFormError(message) {
  const error = document.getElementById("followup-form-error");
  error.textContent = message;
  error.hidden = !message;
}

/**
 * Fills a dropdown. choices is a list of [value, label]. blankLabel, when
 * given, adds a first option with an empty value (for example "Not recorded").
 */
function fillSelect(select, choices, blankLabel) {
  const options = [];
  if (blankLabel) options.push(new Option(blankLabel, ""));
  choices.forEach(([value, label]) => options.push(new Option(label, value)));
  select.replaceChildren(...options);
}
