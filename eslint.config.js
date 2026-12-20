/**
 * ESLint settings ("flat config", the format ESLint 9 uses).
 *
 * ESLint reads this list from top to bottom. Each entry says which files it
 * is for ("files") and what to switch on for them. When several entries match
 * a file, the later entry wins where they disagree. An entry with no "files"
 * applies to every file that some other entry lists.
 *
 * Which code runs where, and so which built-in names ("globals") it may use:
 *   backend/Code.gs       Google's Apps Script servers: only the Apps Script services
 *   shared.js             a web browser, plus Google's sign-in library
 *   app.js, patient.js,
 *   new-patient.js        a web browser, plus the functions shared.js defines
 *   insights.js           the same, plus Chart (from vendor/chartjs/)
 *   vendor/               not checked: third-party code kept exactly as published
 *   backend/tests/, and
 *   this file             Node.js, on a developer's computer or on GitHub Actions
 *
 * Run it with:   npm run lint
 * (which also fails on any warning, not only on errors)
 */
const js = require("@eslint/js");
const globals = require("globals");

// The Apps Script services Code.gs uses. "readonly" means the code may use
// them but never assign a new value to them.
const APPS_SCRIPT_GLOBALS = {
  SpreadsheetApp: "readonly",
  ContentService: "readonly",
  Session: "readonly",
  Utilities: "readonly",
  UrlFetchApp: "readonly",
  Logger: "readonly",
  ScriptApp: "readonly", // the daily trigger (installDailyScheduleTrigger)
  LockService: "readonly", // one scheduling run at a time (scheduleFollowups)
  // The Sheets API advanced service, switched on in backend/appsscript.json.
  Sheets: "readonly",
};

// The names shared.js defines for the page scripts that load after it
// (app.js, patient.js, insights.js and new-patient.js). Every page loads
// shared.js first; see the <script> tags in index.html, patient.html,
// insights.html and new-patient.html.
const SHARED_GLOBALS = Object.fromEntries(
  [
    "startPage",
    "TENANT_NAME",
    "postToServer",
    "showLoading",
    "showState",
    "showAccount",
    "showError",
    "showLoadError",
    "showToast",
    "makeActionButton",
    "setBusy",
    "makePhoneLink",
    "patientPageUrl",
    "setText",
    "formatFollowupType",
    "formatDate",
    "formatTimestamp",
    "plural",
    "daysBetween",
    "todayInSouthAfrica",
    "OVERDUE_AFTER_DAYS",
    "CRITICAL_AFTER_DAYS",
    "CRITICAL_EXPLANATION",
    "makeInfoTip",
    "makeCriticalBadge",
    "hideInfoTipsOutside",
    "hideShownInfoTips",
    "makeDateField",
    "isoToDayMonthYear",
    "parseDayMonthYear",
    "AMPUTATION_LEVELS",
    "BILATERAL",
    "NOT_RECORDED",
    "PATIENT_CHOICES",
    "sameText",
    "fillSelect",
    "signedInEmailFromToken",
  ].map((name) => [name, "readonly"])
);

module.exports = [
  // Third-party code kept exactly as published (Chart.js). Not ours to lint.
  { ignores: ["vendor/"] },

  // ESLint's recommended rules, for every file listed below.
  js.configs.recommended,

  // Settings shared by all our JavaScript and Apps Script files.
  {
    files: ["**/*.js", "**/*.gs"],
    languageOptions: {
      // The JavaScript version Apps Script's V8 runtime and our browsers
      // understand. It also gives the standard names such as Promise and Map.
      ecmaVersion: 2020,
      // Plain scripts, not ES modules: no import or export statements.
      sourceType: "script",
    },
  },

  // Code.gs runs on Google's servers, which are neither a browser nor Node,
  // so it only gets the Apps Script services.
  // Apps Script calls doGet, doPost and the test* functions by name from
  // outside the file, so top-level functions that look unused are not.
  // Unused variables inside functions are still errors.
  {
    files: ["backend/**/*.gs"],
    languageOptions: {
      globals: APPS_SCRIPT_GLOBALS,
    },
    rules: {
      "no-unused-vars": ["error", { vars: "local" }],
    },
  },

  // shared.js runs in the browser. It loads Google's sign-in library at run
  // time, which then creates the global "google". Its top-level functions
  // are used by the page scripts loaded after it, so ones that look unused
  // here are not.
  {
    files: ["shared.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        google: "readonly",
      },
    },
    rules: {
      "no-unused-vars": ["error", { vars: "local" }],
    },
  },

  // app.js (the dashboard), patient.js (the patient record page) and
  // new-patient.js (the Add patient page) run in the browser after shared.js.
  {
    files: ["app.js", "patient.js", "new-patient.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...SHARED_GLOBALS,
      },
    },
  },

  // insights.js (the Insights page) runs in the browser after shared.js and
  // vendor/chartjs/chart.umd.min.js, which creates the global "Chart".
  {
    files: ["insights.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...SHARED_GLOBALS,
        Chart: "readonly",
      },
    },
  },

  // The tests and this settings file run in Node.js.
  {
    files: ["backend/tests/**/*.js", "eslint.config.js"],
    languageOptions: {
      globals: globals.node,
    },
  },
];
