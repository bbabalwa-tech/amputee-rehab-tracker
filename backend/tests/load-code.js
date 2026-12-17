/**
 * Loads backend/Code.gs into Node.js with pretend versions of the Google
 * services it uses (SpreadsheetApp, Session, Utilities, ContentService,
 * UrlFetchApp, Logger). This lets the tests run on any computer with no Google account.
 *
 * Only the small parts of each Google service that Code.gs calls are faked.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const CODE_PATH = path.join(__dirname, "..", "Code.gs");
const SA_TIME_ZONE = "Africa/Johannesburg";

/** Same output as Utilities.formatDate(date, timeZone, "yyyy-MM-dd"). */
function formatDay(date, timeZone) {
  // The en-CA locale writes dates as 2025-07-10.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** A pretend Sheet tab holding a header row plus data rows. */
function fakeSheet(name, rows) {
  const sheet = {
    rows: rows,
    frozenRows: 0,
    format: {},
    getName: () => name,
    getLastColumn: () => (rows.length ? rows[0].length : 0),
    getLastRow: () => rows.length,
    getRange: (row, col, numRows, numCols) => {
      const range = {
        getValues: () =>
          rows.slice(row - 1, row - 1 + numRows).map((r) => {
            const out = r.slice(col - 1, col - 1 + numCols);
            while (out.length < numCols) out.push("");
            return out;
          }),
        setValues: (values) => {
          values.forEach((valueRow, i) => {
            const target = rows[row - 1 + i] || (rows[row - 1 + i] = []);
            valueRow.forEach((v, j) => {
              target[col - 1 + j] = v;
            });
          });
          return range;
        },
        setFontWeight: (weight) => {
          sheet.format.fontWeight = weight;
          return range;
        },
        setBackground: (colour) => {
          sheet.format.background = colour;
          return range;
        },
      };
      return range;
    },
    setFrozenRows: (n) => {
      sheet.frozenRows = n;
    },
    appendRow: (r) => rows.push(r),
  };
  return sheet;
}

/**
 * Loads Code.gs. Options:
 *   tabs:          { "Patients": [[headers], [row], ...], ... }
 *   now:           the moment "now" should be (a Date)
 *   sheetTimeZone: the spreadsheet's time zone setting
 *   config:        values to put into Code.gs's CONFIG, for example
 *                  { GOOGLE_CLIENT_ID: "test-client" }
 *   tokenInfo:     function(token) returning { code, body } for the pretend
 *                  Google token check. Without it, every token is refused.
 */
function loadCode(options) {
  const opts = options || {};
  const tabs = {};
  Object.keys(opts.tabs || {}).forEach((name) => {
    tabs[name] = fakeSheet(name, opts.tabs[name]);
  });
  const logs = [];
  const tokenInfoCalls = [];
  const tokenInfo = opts.tokenInfo || (() => ({ code: 400, body: '{"error":"invalid_token"}' }));
  const RealDate = Date;
  const fixedNow = opts.now ? opts.now.getTime() : RealDate.now();

  // A Date that says "now" is fixedNow, so tests always run on the same day.
  function FakeDate(...args) {
    if (!(this instanceof FakeDate)) return new RealDate(fixedNow).toString();
    return args.length ? new RealDate(...args) : new RealDate(fixedNow);
  }
  FakeDate.UTC = RealDate.UTC;
  FakeDate.parse = RealDate.parse;
  FakeDate.now = () => fixedNow;
  FakeDate.prototype = RealDate.prototype;

  const context = {
    Date: FakeDate,
    Session: {
      getEffectiveUser: () => ({ getEmail: () => "owner@example.com" }),
      getScriptTimeZone: () => SA_TIME_ZONE,
    },
    Utilities: {
      getUuid: () => "uuid-" + Math.random().toString(16).slice(2),
      formatDate: (date, timeZone, pattern) => {
        if (pattern !== "yyyy-MM-dd") throw new Error("Fake only supports yyyy-MM-dd");
        return formatDay(date, timeZone);
      },
    },
    SpreadsheetApp: {
      openById: () => ({
        getSheetByName: (name) => tabs[name] || null,
        getSpreadsheetTimeZone: () => opts.sheetTimeZone || SA_TIME_ZONE,
        insertSheet: (name) => {
          tabs[name] = fakeSheet(name, []);
          return tabs[name];
        },
      }),
    },
    UrlFetchApp: {
      fetch: (url) => {
        const token = decodeURIComponent(url.split("?id_token=")[1] || "");
        tokenInfoCalls.push(token);
        const answer = tokenInfo(token);
        return {
          getResponseCode: () => answer.code,
          getContentText: () => answer.body,
        };
      },
    },
    ContentService: {
      MimeType: { JSON: "application/json" },
      createTextOutput: (text) => ({
        text: text,
        mimeType: null,
        setMimeType(m) {
          this.mimeType = m;
          return this;
        },
        getContent() {
          return this.text;
        },
      }),
    },
    Logger: { log: (x) => logs.push(x) },
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(CODE_PATH, "utf8"), context, { filename: "Code.gs" });
  // CONFIG is a const inside Code.gs, so it is not on the context object.
  // Changing its properties from inside the same context works.
  if (opts.config) {
    context.__configOverrides = opts.config;
    vm.runInContext("Object.assign(CONFIG, __configOverrides);", context);
  }
  context.logs = logs;
  context.tokenInfoCalls = tokenInfoCalls;
  context.tabs = tabs;
  return context;
}

/**
 * A date cell as Google Sheets hands it to Apps Script: midnight on that
 * calendar day in the spreadsheet's time zone. South Africa is always UTC+2
 * (no daylight saving), so midnight there is 22:00 UTC the day before.
 */
function sheetDateCell(isoDay) {
  return new Date(isoDay + "T00:00:00+02:00");
}

module.exports = { loadCode, sheetDateCell, formatDay, SA_TIME_ZONE };
