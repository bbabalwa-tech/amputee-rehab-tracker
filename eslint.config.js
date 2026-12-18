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
 *   app.js                a web browser, plus Google's sign-in library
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
  // The Sheets API advanced service, switched on in backend/appsscript.json.
  Sheets: "readonly",
};

module.exports = [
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

  // app.js runs in the browser. It also uses Google's sign-in library, which
  // it loads at run time and which then creates the global "google".
  {
    files: ["app.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        google: "readonly",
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
